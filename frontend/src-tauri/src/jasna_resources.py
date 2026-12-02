"""Read-only, per-worker resource sampling. No extra packages or child tools.

Process metrics cover this worker and descendants. NVML metrics cover each whole
GPU; they must never be presented as this task's private utilization or VRAM.
"""
import ctypes as C
from ctypes import wintypes as W
import json
import math
import os
from pathlib import Path
import re
import threading
import time


class Stats:
    def __init__(self):
        self.samples=0;self.peak=None;self.minimum=None;self.weighted=0.;self.observed=0.;self.last=None

    def observe(self,value):
        if value is None or not math.isfinite(value) or value<0:return
        self.samples+=1;self.last=value
        self.peak=value if self.peak is None else max(self.peak,value)
        self.minimum=value if self.minimum is None else min(self.minimum,value)

    def integrate(self,value,seconds):
        if value is not None and math.isfinite(value) and value>=0 and seconds>0:
            self.weighted+=value*seconds;self.observed+=seconds

    def summary(self):
        return {"average":self.weighted/self.observed if self.observed else self.last,"peak":self.peak,
                "minimum":self.minimum,"samples":self.samples,"observedMs":round(self.observed*1000)}


class Accumulator:
    def __init__(self):self.metrics={};self.previous=None;self.samples=0

    def close_interval(self,at):
        if self.previous:
            old_at,old=self.previous;duration=max(0,at-old_at)
            for key,value in old.items():self.metrics.setdefault(key,Stats()).integrate(value,duration)
        self.previous=None

    def add(self,at,values):
        self.close_interval(at)
        for key,value in values.items():self.metrics.setdefault(key,Stats()).observe(value)
        self.previous=(at,dict(values));self.samples+=1

    def summary(self):return {key:stats.summary() for key,stats in self.metrics.items()}


def descendants(root,parents):
    found={root}
    while True:
        children={pid for pid,parent in parents.items() if parent in found}
        expanded=found|children
        if expanded==found:return found
        found=expanded


def gpu_process_values(rows,pids):
    engines={};compute={};has_compute=any("engtype_Compute" in name for name,value in rows)
    for name,value in rows:
        match=re.search(r"(?:^|_)pid_(\d+)_",name)
        if not match or int(match.group(1)) not in pids:continue
        name=re.sub(r"#\d+$","",name)
        suffix=name[name.find("_luid_"):] if "_luid_" in name else name
        engines[suffix]=engines.get(suffix,0)+value
        if "engtype_Compute" in name:compute[suffix]=compute.get(suffix,0)+value
    return min(100.,max(engines.values(),default=0.)),min(100.,max(compute.values(),default=0.)) if has_compute else None


class PdhGpu:
    class ValueUnion(C.Union):_fields_=[("doubleValue",C.c_double),("longValue",W.LONG),("largeValue",C.c_longlong)]
    class Value(C.Structure):pass
    class Item(C.Structure):pass
    Value._anonymous_=("value",);Value._fields_=[("CStatus",W.DWORD),("value",ValueUnion)]
    Item._fields_=[("szName",W.LPWSTR),("FmtValue",Value)]

    def __init__(self,issues):
        self.issues=issues;self.query=C.c_void_p();self.counters={};self.pdh=C.WinDLL("pdh.dll")
        self.pdh.PdhOpenQueryW.argtypes=[W.LPCWSTR,C.c_size_t,C.POINTER(C.c_void_p)]
        self.pdh.PdhAddEnglishCounterW.argtypes=[C.c_void_p,W.LPCWSTR,C.c_size_t,C.POINTER(C.c_void_p)]
        self.pdh.PdhCollectQueryData.argtypes=[C.c_void_p]
        self.pdh.PdhGetFormattedCounterArrayW.argtypes=[C.c_void_p,W.DWORD,C.POINTER(W.DWORD),C.POINTER(W.DWORD),C.c_void_p]
        self.pdh.PdhCloseQuery.argtypes=[C.c_void_p]
        if self.pdh.PdhOpenQueryW(None,0,C.byref(self.query)):raise OSError("PDH query unavailable")
        for key,path in {"engines":r"\GPU Engine(*)\Utilization Percentage",
                         "dedicated":r"\GPU Process Memory(*)\Dedicated Usage",
                         "shared":r"\GPU Process Memory(*)\Shared Usage"}.items():
            handle=C.c_void_p();status=self.pdh.PdhAddEnglishCounterW(self.query,path,0,C.byref(handle))
            if status:self.issues["pdh-"+key]="计数器不可用，代码 "+str(status & 0xffffffff)
            else:self.counters[key]=handle
        self.pdh.PdhCollectQueryData(self.query)

    def rows(self,key):
        handle=self.counters.get(key)
        if not handle:return None
        size=W.DWORD();count=W.DWORD();fmt=0x200|0x8000
        status=self.pdh.PdhGetFormattedCounterArrayW(handle,fmt,C.byref(size),C.byref(count),None)
        if status & 0xffffffff!=0x800007d2:return None
        buffer=C.create_string_buffer(size.value)
        status=self.pdh.PdhGetFormattedCounterArrayW(handle,fmt,C.byref(size),C.byref(count),buffer)
        if status:return None
        items=C.cast(buffer,C.POINTER(self.Item));rows=[]
        for index in range(count.value):
            item=items[index];value=item.FmtValue.doubleValue
            if item.FmtValue.CStatus in (0,1) and math.isfinite(value) and value>=0:rows.append((item.szName,value))
        return rows if rows or not count.value else None

    def sample(self,pids):
        values={"processGpuPercent":None,"processComputePercent":None,"processDedicatedGpuBytes":None,"processSharedGpuBytes":None}
        if self.pdh.PdhCollectQueryData(self.query):return values
        engines=self.rows("engines")
        if engines is not None:
            values["processGpuPercent"],values["processComputePercent"]=gpu_process_values(engines,pids)
        for key,metric in (("dedicated","processDedicatedGpuBytes"),("shared","processSharedGpuBytes")):
            rows=self.rows(key)
            if rows is not None:
                values[metric]=sum(value for name,value in rows if (m:=re.search(r"(?:^|_)pid_(\d+)_",name)) and int(m.group(1)) in pids)
        return values

    def close(self):
        if self.query:self.pdh.PdhCloseQuery(self.query);self.query=None


class Nvml:
    class Memory(C.Structure):_fields_=[("total",C.c_ulonglong),("free",C.c_ulonglong),("used",C.c_ulonglong)]
    class Utilization(C.Structure):_fields_=[("gpu",C.c_uint),("memory",C.c_uint)]

    def __init__(self,issues):
        self.issues=issues;self.devices=[]
        path=Path(os.environ.get("SystemRoot","C:/Windows"))/"System32/nvml.dll"
        self.lib=C.CDLL(str(path))
        if self.lib.nvmlInit_v2():raise OSError("NVML initialization failed")
        self.lib.nvmlDeviceGetHandleByIndex_v2.argtypes=[C.c_uint,C.POINTER(C.c_void_p)]
        for name in ("nvmlDeviceGetName","nvmlDeviceGetUUID"):
            getattr(self.lib,name).argtypes=[C.c_void_p,C.c_char_p,C.c_uint]
        self.lib.nvmlDeviceGetMemoryInfo.argtypes=[C.c_void_p,C.POINTER(self.Memory)]
        self.lib.nvmlDeviceGetUtilizationRates.argtypes=[C.c_void_p,C.POINTER(self.Utilization)]
        self.lib.nvmlDeviceGetTemperature.argtypes=[C.c_void_p,C.c_uint,C.POINTER(C.c_uint)]
        self.lib.nvmlDeviceGetPowerUsage.argtypes=[C.c_void_p,C.POINTER(C.c_uint)]
        count=C.c_uint()
        if self.lib.nvmlDeviceGetCount_v2(C.byref(count)):raise OSError("NVML device enumeration failed")
        for index in range(count.value):
            handle=C.c_void_p()
            if self.lib.nvmlDeviceGetHandleByIndex_v2(index,C.byref(handle)):continue
            name=C.create_string_buffer(128);uid=C.create_string_buffer(128)
            self.lib.nvmlDeviceGetName(handle,name,len(name));self.lib.nvmlDeviceGetUUID(handle,uid,len(uid))
            self.devices.append({"index":index,"name":name.value.decode(errors="replace"),"uuid":uid.value.decode(errors="replace"),"handle":handle})

    def sample(self):
        rows=[]
        for device in self.devices:
            handle=device["handle"];memory=self.Memory();util=self.Utilization();temp=C.c_uint();power=C.c_uint()
            values={"usedBytes":None,"freeBytes":None,"utilizationPercent":None,"memoryControllerPercent":None,"temperatureC":None,"powerW":None}
            total=None
            if not self.lib.nvmlDeviceGetMemoryInfo(handle,C.byref(memory)):
                total=memory.total;values.update(usedBytes=memory.used,freeBytes=memory.free)
            if not self.lib.nvmlDeviceGetUtilizationRates(handle,C.byref(util)):
                values.update(utilizationPercent=util.gpu,memoryControllerPercent=util.memory)
            if not self.lib.nvmlDeviceGetTemperature(handle,0,C.byref(temp)):values["temperatureC"]=temp.value
            if not self.lib.nvmlDeviceGetPowerUsage(handle,C.byref(power)):values["powerW"]=power.value/1000
            rows.append({**{k:v for k,v in device.items() if k!="handle"},"totalBytes":total,"scope":"device-global","metrics":values})
        return rows

    def close(self):self.lib.nvmlShutdown()


class WindowsSampler:
    class ProcessEntry(C.Structure):
        _fields_=[("dwSize",W.DWORD),("cntUsage",W.DWORD),("pid",W.DWORD),("heap",C.c_size_t),("module",W.DWORD),
                  ("threads",W.DWORD),("parent",W.DWORD),("priority",W.LONG),("flags",W.DWORD),("name",W.WCHAR*260)]
    class MemoryStatus(C.Structure):
        _fields_=[("length",W.DWORD),("load",W.DWORD),("total",C.c_ulonglong),("available",C.c_ulonglong),
                  ("totalPage",C.c_ulonglong),("availablePage",C.c_ulonglong),("totalVirtual",C.c_ulonglong),
                  ("availableVirtual",C.c_ulonglong),("availableExtended",C.c_ulonglong)]
    class ProcessMemory(C.Structure):
        _fields_=[("cb",W.DWORD),("pageFaults",W.DWORD)]+[(key,C.c_size_t) for key in
                   ("peakWorkingSet","workingSet","peakPagedPool","pagedPool","peakNonpagedPool","nonpagedPool","pagefile","peakPagefile","private")]
    class Io(C.Structure):_fields_=[(key,C.c_ulonglong) for key in ("readOps","writeOps","otherOps","readBytes","writeBytes","otherBytes")]

    def __init__(self,root_pid=None):
        if os.name!="nt":raise OSError("当前平台不支持Windows任务进程采样")
        self.memory_total=None
        self.root=root_pid or os.getpid();self.issues={};self.previous={};self.previous_at=None;self.system_cpu=None
        self.kernel=C.WinDLL("kernel32.dll",use_last_error=True);self.psapi=C.WinDLL("psapi.dll",use_last_error=True)
        self.kernel.CreateToolhelp32Snapshot.argtypes=[W.DWORD,W.DWORD];self.kernel.CreateToolhelp32Snapshot.restype=W.HANDLE
        self.kernel.Process32FirstW.argtypes=[W.HANDLE,C.POINTER(self.ProcessEntry)];self.kernel.Process32NextW.argtypes=[W.HANDLE,C.POINTER(self.ProcessEntry)]
        self.kernel.CloseHandle.argtypes=[W.HANDLE]
        self.kernel.OpenProcess.argtypes=[W.DWORD,W.BOOL,W.DWORD];self.kernel.OpenProcess.restype=W.HANDLE
        self.kernel.GetProcessTimes.argtypes=[W.HANDLE,*([C.POINTER(W.FILETIME)]*4)]
        self.kernel.GetSystemTimes.argtypes=[C.POINTER(W.FILETIME)]*3
        self.kernel.GetProcessIoCounters.argtypes=[W.HANDLE,C.POINTER(self.Io)]
        self.kernel.GlobalMemoryStatusEx.argtypes=[C.POINTER(self.MemoryStatus)]
        self.psapi.GetProcessMemoryInfo.argtypes=[W.HANDLE,C.POINTER(self.ProcessMemory),W.DWORD]
        try:self.pdh=PdhGpu(self.issues)
        except Exception as error:self.pdh=None;self.issues["pdh"]=str(error)
        try:self.nvml=Nvml(self.issues)
        except Exception as error:self.nvml=None;self.issues["nvml"]=str(error)

    @staticmethod
    def ticks(value):return (value.dwHighDateTime<<32)|value.dwLowDateTime

    def processes(self):
        handle=self.kernel.CreateToolhelp32Snapshot(2,0);parents={};names={}
        if handle==C.c_void_p(-1).value:raise OSError("任务子进程列表读取失败")
        try:
            entry=self.ProcessEntry();entry.dwSize=C.sizeof(entry);ok=self.kernel.Process32FirstW(handle,C.byref(entry))
            while ok:
                parents[entry.pid]=entry.parent;names[entry.pid]=entry.name
                ok=self.kernel.Process32NextW(handle,C.byref(entry))
        finally:self.kernel.CloseHandle(handle)
        pids=descendants(self.root,parents)&parents.keys()
        return pids,[{"pid":pid,"parent":parents[pid],"name":names[pid]} for pid in sorted(pids)]

    def sample(self):
        now=time.monotonic();pids,processes=self.processes();current={};rss=private=cpu_delta=read_delta=write_delta=0;readable=bool(pids)
        for pid in pids:
            handle=self.kernel.OpenProcess(0x410,False,pid)
            if not handle:
                if C.get_last_error()==5:readable=False;self.issues["process-access"]="部分任务进程无查询权限，进程内存/I/O不计作完整采样"
                continue
            try:
                memory=self.ProcessMemory();memory.cb=C.sizeof(memory)
                if self.psapi.GetProcessMemoryInfo(handle,C.byref(memory),C.sizeof(memory)):rss+=memory.workingSet;private+=memory.private
                else:readable=False;self.issues["process-memory"]="部分任务进程内存计数读取失败"
                times=[W.FILETIME() for _ in range(4)];io=self.Io()
                if self.kernel.GetProcessTimes(handle,*[C.byref(t) for t in times]) and self.kernel.GetProcessIoCounters(handle,C.byref(io)):
                    row=(self.ticks(times[0]),(self.ticks(times[2])+self.ticks(times[3]))/1e7,io.readBytes,io.writeBytes);current[pid]=row
                    old=self.previous.get(pid)
                    if old and old[0]==row[0]:cpu_delta+=max(0,row[1]-old[1]);read_delta+=max(0,row[2]-old[2]);write_delta+=max(0,row[3]-old[3])
                    elif self.previous_at is not None:cpu_delta+=row[1];read_delta+=row[2];write_delta+=row[3]
                else:readable=False;self.issues["process-times"]="部分任务进程CPU或I/O计数读取失败"
            finally:self.kernel.CloseHandle(handle)
        interval=now-self.previous_at if self.previous_at is not None else 0
        values={"processWorkingSetBytes":rss if readable else None,"processPrivateBytes":private if readable else None,
                "processCpuPercent":min(100.,cpu_delta/interval/max(1,os.cpu_count() or 1)*100) if interval and readable else None,
                "processIoReadBytesPerSec":read_delta/interval if interval and readable else None,
                "processIoWriteBytesPerSec":write_delta/interval if interval and readable else None,
                "systemCpuPercent":None,"systemMemoryUsedBytes":None,"systemMemoryAvailableBytes":None}
        self.previous=current;self.previous_at=now
        status=self.MemoryStatus();status.length=C.sizeof(status)
        if self.kernel.GlobalMemoryStatusEx(C.byref(status)):
            self.memory_total=status.total
            values.update(systemMemoryUsedBytes=status.total-status.available,systemMemoryAvailableBytes=status.available)
        times=[W.FILETIME() for _ in range(3)]
        if self.kernel.GetSystemTimes(*[C.byref(t) for t in times]):
            sample=tuple(self.ticks(t) for t in times)
            if self.system_cpu:
                idle,kernel,user=[a-b for a,b in zip(sample,self.system_cpu)];total=kernel+user
                if total>0:values["systemCpuPercent"]=max(0,min(100.,(total-idle)/total*100))
            self.system_cpu=sample
        if not pids:self.issues["process-exited"]="任务进程未运行，进程指标保持未采样"
        if self.pdh and pids:values.update(self.pdh.sample(pids))
        else:values.update(processGpuPercent=None,processComputePercent=None,processDedicatedGpuBytes=None,processSharedGpuBytes=None)
        return {"metrics":values,"gpus":self.nvml.sample() if self.nvml else [],"processes":processes}

    def close(self):
        if self.pdh:self.pdh.close()
        if self.nvml:self.nvml.close()


class ResourceMonitor:
    def __init__(self,directory,root_pid=None,interval=1.,provider=None):
        self.directory=Path(directory);self.interval=interval;self.provider=provider;self.root_pid=root_pid or os.getpid()
        self.overall=Accumulator();self.phases={};self.devices={};self.device_meta={};self.issues={}
        self.started=time.monotonic();self.started_at=int(time.time()*1000);self.phase="preparing";self.previous_phase=None;self.official_calls=0;self.processing_observed=False
        self.stop_event=threading.Event();self.thread=None;self.result=None;self.lock=threading.RLock();self.stream=None
        self.stage_timings = {}
        self.stage_path = self.directory / "stage-timings.jsonl"
        self.stage_stream = None

    def set_phase(self,value):
        with self.lock:
            self.phase=value
            if value=="initializing":self.official_calls+=1
            if value=="processing":self.processing_observed=True

    def record_timing(self, stage, started, ended):
        with self.lock:
            if self.result is not None:
                return
            elapsed = round((ended - started) * 1000)
            total = self.stage_timings.setdefault(stage, {"count": 0, "elapsedMs": 0})
            total["count"] += 1
            total["elapsedMs"] += elapsed
            if "stageTimings" in self.issues:
                return
            try:
                if self.stage_stream is None:
                    self.stage_stream = self.stage_path.open("w", encoding="utf-8", buffering=1)
                self.stage_stream.write(json.dumps({"stage": stage,
                    "startMs": round((started - self.started) * 1000),
                    "endMs": round((ended - self.started) * 1000)}) + "\n")
            except OSError as error:
                self.issues["stageTimings"] = f"无法写入阶段计时明细：{error}"

    def start(self):
        if not self.directory.is_absolute():raise ValueError("资源记录目录必须是绝对路径")
        self.directory.mkdir(parents=True,exist_ok=True)
        self.stream=(self.directory/'resource-samples.jsonl').open('w',encoding='utf-8',buffering=1)
        try:self.provider=self.provider or WindowsSampler(self.root_pid)
        except Exception as error:self.issues["provider"]=str(error)
        self.sample()
        self.thread=threading.Thread(target=self.loop,daemon=True);self.thread.start()
        return self

    def sample(self):
        with self.lock:
            try:point=self.provider.sample() if self.provider else {"metrics":{},"gpus":[],"processes":[]}
            except Exception as error:self.issues['sampling']=str(error);point={"metrics":{},"gpus":[],"processes":[]}
            at=time.monotonic()-self.started;flat=dict(point['metrics'])
            for device in point['gpus']:
                key=device['uuid'] or str(device['index']);self.device_meta[key]={k:v for k,v in device.items() if k!='metrics'}
                for name,value in device['metrics'].items():flat['gpu:'+key+':'+name]=value
            self.overall.add(at,flat)
            # A phase transition ends the prior phase with its last observed values;
            # durations/averages are sampled estimates, not kernel instrumentation.
            if self.previous_phase and self.previous_phase!=self.phase:
                prior=self.phases[self.previous_phase]
                prior.close_interval(at)
            self.phases.setdefault(self.phase,Accumulator()).add(at,flat);self.previous_phase=self.phase
            if self.stream:self.stream.write(json.dumps({"at":int(time.time()*1000),"elapsedMs":round(at*1000),"phase":self.phase,**point},ensure_ascii=True)+'\n')

    def loop(self):
        while not self.stop_event.wait(self.interval):self.sample()

    def stop(self,status="done"):
        with self.lock:
            if self.result is not None:return self.result
            self.stop_event.set()
        if self.thread and self.thread is not threading.current_thread():self.thread.join()
        with self.lock:
            if self.result is not None:return self.result
            self.sample();stats=self.overall.summary();gpu_rows=[]
            for key,metadata in self.device_meta.items():
                prefix='gpu:'+key+':'
                gpu_rows.append({**metadata,"metrics":{name[len(prefix):]:value for name,value in stats.items() if name.startswith(prefix)}})
            if self.provider:
                self.issues.update(getattr(self.provider,'issues',{}))
                try:self.provider.close()
                except Exception as error:self.issues["close"]=str(error)
            if self.stage_stream is not None:
                try:
                    self.stage_stream.close()
                except OSError as error:
                    self.issues["stageTimings"] = f"无法保存阶段计时明细：{error}"
                self.stage_stream = None
            self.result={"version":1,"status":status,"startedAt":self.started_at,"endedAt":int(time.time()*1000),
                         "elapsedMs":round((time.monotonic()-self.started)*1000),"intervalMs":round(self.interval*1000),
                         "systemMemoryTotalBytes":getattr(self.provider,"memory_total",None),"logicalCpuCount":os.cpu_count(),
                         "officialCalls":self.official_calls,"processingObserved":self.processing_observed,
                         "samples":self.overall.samples,"scope":"worker-process-tree","rootPid":self.root_pid,
                         "metricSources":{"processMemory":"GetProcessMemoryInfo: worker and descendants","processGpuMemory":"PDH GPU Process Memory: worker and descendants, all adapters","processGpu":"PDH busiest physical engine in task tree","system":"Windows whole-system counters","gpus":"NVML whole-device metrics, includes other processes"},
                         "metrics":{key:value for key,value in stats.items() if not key.startswith('gpu:')},"gpus":gpu_rows,
                         "phases":{key:{"samples":value.samples,"metrics":value.summary()} for key,value in self.phases.items()},
                         "issues":dict(self.issues),"summaryPath":str(self.directory/'resources.json'),"timelinePath":str(self.directory/'resource-samples.jsonl')}
            if self.stage_timings:
                self.result["stageTimings"] = self.stage_timings
                if "stageTimings" not in self.issues:
                    self.result["stageTimingsPath"] = str(self.stage_path)
            if self.stream:self.stream.close();self.stream=None
            target=self.directory/'resources.json';temporary=target.with_suffix('.tmp')
            try:
                temporary.write_text(json.dumps(self.result,ensure_ascii=True,indent=2),encoding='utf-8');temporary.replace(target)
            except OSError as error:self.result["issues"]["output"]="汇总文件保存失败："+str(error)
            return self.result
