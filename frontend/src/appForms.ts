import { appCapabilities, handleAppCommand, registerAppCommands, registerBenchmarkWindow, type AppArgs } from "./appCommands";
import { withFileChoice } from "./appFileDialog";
import { redactRuntimeMessage } from "./runtimeLog";

const controls = "button,select,textarea,input:not([type=hidden]),summary,[role=button],[role=menuitem],[role=tab],[role=option],[role=switch],[role=checkbox]";
const sensitive = /密码|密钥|令牌|api.?key|password|secret|bearer|access.?token/i;
const ids = new WeakMap<HTMLElement, { id:string; signature:string }>();
const short = (text: string | null | undefined) => redactRuntimeMessage((text ?? "").trim().replace(/\s+/g," ").slice(0,160));
const isField = (item:HTMLElement) => item instanceof HTMLTextAreaElement || item instanceof HTMLInputElement || item instanceof HTMLSelectElement;

function inventory() {
  const dialogs = document.querySelectorAll<HTMLElement>("dialog[open],[aria-modal=true]:not([hidden])");
  const modal = Array.from(dialogs).reverse().find(item=>item.getClientRects().length);
  const result = [];
  for (const node of (modal ?? document).querySelectorAll<HTMLElement>(controls)) {
    if (!node.getClientRects().length || node.closest("[inert],[hidden],[aria-hidden=true]") ||
        getComputedStyle(node).visibility !== "visible") continue;
    const field = isField(node);
    const type = node.getAttribute("role") || (node instanceof HTMLInputElement ? node.type : node.localName);
    const label = short(node.ariaLabel || node.dataset.tooltip || node.title ||
      (field ? node.labels?.[0]?.textContent || node.getAttribute("placeholder") || node.name : node.innerText));
    if (type==="password" || sensitive.test(label+" "+node.id+" "+(field?node.name:""))) continue;
    const disabled = node.matches(":disabled,[aria-disabled=true],[readonly]") || !!node.closest("[aria-disabled=true]");
    const signature = JSON.stringify([type,label,disabled,node.closest("[data-image-id]")?.getAttribute("data-image-id")]);
    const previous=ids.get(node);
    const id=previous?.signature===signature ? previous.id : crypto.randomUUID();
    ids.set(node,{id,signature});
    result.push({node, info:{ id,type,label,disabled,
      pressed:node.getAttribute("aria-pressed") ?? undefined, expanded:node.getAttribute("aria-expanded") ?? undefined,
      checked:node instanceof HTMLInputElement && ["radio","checkbox"].includes(node.type) ? node.checked : undefined,
      options:node instanceof HTMLSelectElement ? Array.from(node.options,o=>({label:short(o.text),value:o.value,selected:o.selected,disabled:o.disabled})) : undefined }});
  }
  return { dialog:modal ? short(modal.querySelector("h1,h2,h3,h4,[role=heading]")?.textContent || modal.ariaLabel) : undefined, result };
}

export function formAction(action:string, args: AppArgs) {
  const {dialog,result}=inventory();
  if (action==="list") {
    const filter=String(args.filter ?? "").toLowerCase();
    const items=result.filter(row=>row.info.label.toLowerCase().includes(filter));
    const start=Number(args.offset ?? 0), limit=Number(args.limit ?? 100);
    if (!Number.isSafeInteger(start)||start<0||!Number.isInteger(limit)||limit<1||limit>250) throw Error("分页参数无效");
    return {dialog,total:items.length,items:items.slice(start,start+limit).map(row=>row.info)};
  }
  const row=result.find(entry=>entry.info.id===args.id);
  if (!row || row.info.disabled) throw Error("控件已过期、被遮挡或不可用，请重新查询");
  const {node}=row;
  if (args.confirm!==true) throw Error("修改操作需要 confirm=true");
  if (action==="set") {
    if (!isField(node)) throw Error("此控件不可编辑");
    if (node instanceof HTMLInputElement && ["checkbox","radio"].includes(node.type)) {
      if (typeof args.value!=="boolean" || node.type==="radio" && !args.value) throw Error("需要有效的勾选状态");
      if (node.checked!==args.value) node.click();
    } else {
      if (node instanceof HTMLInputElement && ["file","submit","button","reset","image"].includes(node.type)) throw Error("此输入类型不支持直接写入");
      if (typeof args.value!=="number" && typeof args.value!=="string") throw Error("需要字符串或数字");
      const value=String(args.value);
      if (node instanceof HTMLSelectElement && !Array.from(node.options).some(o=>o.value===value && !o.disabled))
        throw Error("没有该可用选项");
      const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),"value")!.set!;
      const before=node.value;
      node.focus();
      setter.call(node,value);
      if (!node.validity.valid || node instanceof HTMLInputElement && node.type === "number" && value && !node.value) {
        setter.call(node,before); node.blur(); throw Error("输入值不符合约束");
      }
      node.dispatchEvent(new Event(node instanceof HTMLSelectElement ? "change" : "input",{bubbles:true}));
      node.blur();
    }
  } else if(action==="invoke") {
    withFileChoice(args.paths,()=>node.click());
  } else if(action==="menu") {
    node.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}));
  } else throw Error("未知表单操作");
  return {accepted:true};
}

// Only application windows on this installation's local WebView origin share
// the channel. The main window never accepts actions from auxiliary windows.
export function attachAppForms(name: string) {
  const channel = new BroadcastChannel("llmchat-app-forms-v1");
  if (name !== "main") {
    channel.onmessage = async ({data})=>{
      if (data?.op==="discover") channel.postMessage({op:"present",name});
      if (data?.op!=="request" || data.window!==name) return;
      try {
        if (name==="game-benchmark" && data.command?.module==="jasna") {
          const deadline=Date.now()+8000;
          while (!appCapabilities().jasna && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,50));
          channel.postMessage({op:"response",id:data.request,data:await handleAppCommand(data.command)});
        } else channel.postMessage({op:"response",id:data.request, data:formAction(data.action,data.args)});
      }
      catch(error) { channel.postMessage({op:"response",id:data.request,error:String(error)}); }
    };
    channel.postMessage({op:"present",name});
    window.addEventListener("pagehide",()=>{channel.postMessage({op:"closed",name});channel.close();},{once:true});
    return;
  }
  const windows=new Set(["main"]);
  channel.onmessage=({data})=>{
    if(data?.op==="present")windows.add(data.name);
    if(data?.op==="closed")windows.delete(data.name);
  };
  channel.postMessage({op:"discover"});
  const dispatch=(action:string,command?:AppArgs)=>(args:AppArgs)=>{
    if (!args.window || args.window==="main") return formAction(action,args);
    if (!windows.has(String(args.window))) throw Error("窗口不存在");
    return new Promise((resolve,reject)=>{
      const request=crypto.randomUUID();
      const timer=setTimeout(()=>{remove();windows.delete(String(args.window));reject(Error("辅助窗口未响应"));},command?18000:5000);
      const reply=({data}:MessageEvent)=>{
        if(data?.op!=="response" || data.id!==request) return;
        remove();
        if(data.error) reject(Error(data.error)); else resolve(data.data);
      };
      function remove(){clearTimeout(timer);channel.removeEventListener("message",reply);}
      channel.addEventListener("message",reply);
      channel.postMessage({op:"request",request,action,window:args.window,args,command});
    });
  };
  registerBenchmarkWindow(async command => {
    if (!windows.has("game-benchmark")) {
      window.dispatchEvent(new CustomEvent("llmchat-open-game-benchmark"));
      const deadline=Date.now()+7000;
      while(!windows.has("game-benchmark") && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,50));
    }
    return dispatch("jasna",command)({window:"game-benchmark"});
  });
  registerAppCommands("forms",{
    describe:()=>({list:"window?, filter?, offset?, limit?",invoke:"window?, id, confirm=true, paths?",set:"window?, id, value, confirm=true",menu:"window?, id, confirm=true"}),
    status:()=>({windows:[...windows]}),list:dispatch("list"),invoke:dispatch("invoke"),set:dispatch("set"),menu:dispatch("menu"),
  });
}
