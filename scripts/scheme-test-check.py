"""Image contracts for external scheme adapters, without loading model weights."""
import importlib.util
import io
import json
from pathlib import Path
import sys
import unittest
import tempfile
from unittest.mock import patch
import contextlib
import numpy as np
from PIL import Image
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("scheme", Path(__file__).resolve().parents[1] / "frontend/src-tauri/src/scheme_test.py")
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)
worker.JASNA_SCHEMA = json.loads((Path(__file__).resolve().parents[1] / "frontend/src/jasnaCliOptions.json").read_text(encoding="utf-8"))

class SchemeContracts(unittest.TestCase):
    def test_only_selected_visible_pixels_change(self):
        pixels = np.full((32,48,4), 100, np.uint8)
        pixels[:,:,3] = 255
        pixels[10:15,10:15,3] = 0
        image = Image.fromarray(pixels)
        mask = worker.selected_mask(image, [{"box":[8,8,25,25]}])
        result = np.asarray(worker.paste_selected(image, Image.new("RGB", image.size, "red"), mask))
        np.testing.assert_array_equal(result[~mask], pixels[~mask])
        np.testing.assert_array_equal(result[:,:,3], pixels[:,:,3])
        np.testing.assert_array_equal(result[mask,:3], np.broadcast_to([255,0,0], result[mask,:3].shape))

    def test_invalid_masks_and_different_output_size_fail(self):
        image = Image.new("RGBA", (20,20), "white")
        for box in ([-1,0,5,5], [0,0,21,20], [3,3,3,8], [0.5,1,3,4]):
            with self.assertRaises(ValueError): worker.selected_mask(image, [{"box":box}])
        with self.assertRaises(ValueError): worker.selected_mask(image, [])
        with self.assertRaisesRegex(ValueError, "尺寸"):
            worker.paste_selected(image, Image.new("RGB", (21,20)), np.ones((20,20),bool))

    def test_crops_keep_edge_masks_aligned(self):
        image = Image.new("RGBA", (55,31), "white")
        regions = [{"box":[0,0,8,10]}, {"box":[45,20,55,31]}]
        mask = worker.selected_mask(image, regions)
        for crop, local, bounds in worker.crops(image, regions, mask, 256):
            self.assertEqual(crop.size, (256,256))
            self.assertTrue(local.any())
            self.assertEqual(bounds, (0,0,55,31))

    def test_each_external_scheme_has_file_requirements(self):
        for name in ("aletheia","deepcreampy","hentai","codeformer","lada"):
            self.assertTrue(worker.requirements(name))

    def test_inspection_rejects_empty_weight_paths(self):
        for engine in ("lada",):
            output = io.StringIO()
            with patch.object(Path, "is_file", return_value=True), contextlib.redirect_stdout(output):
                worker.run({"profile":{"engine":engine,"weights":"","inspect":True}})
            value = json.loads(output.getvalue())["value"]
            self.assertFalse(value["ready"])
            self.assertIn("模型权重路径", value["missing"])

class JasnaContracts(unittest.TestCase):
    def test_official_online_and_offline_activation(self):
        for message in ("Active offline", "Active online; offline devices: 1"):
            output = io.StringIO()
            with patch.object(worker, "run_jasna_command", return_value=(0,message)) as command, contextlib.redirect_stdout(output):
                worker.run({"profile":{"engine":"jasna","executable":sys.executable,"inspect":True}})
            value = json.loads(output.getvalue())["value"]
            self.assertTrue(value["ready"])
            self.assertEqual(value["authorization"], message)
            self.assertEqual(command.call_args.args[0], [sys.executable,"--activation-status"])

    def test_image_cli_keeps_original_and_routes_parameters(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory)/"input.png"
            Image.new("RGB",(40,30),(70,110,150)).save(source)
            original = source.read_bytes()
            def official(command, cwd):
                output = Path(command[command.index("--output")+1])
                Image.new("RGB",(40,30),(220,30,40)).save(output)
                return 0,"complete"
            profile = {"input":str(source),"outputDirectory":str(Path(directory)/"output"),"executable":sys.executable,
                       "promptId":"12345678-1234-1234-1234-123456789abc","seed":826,"steps":28,"strength":.55}
            with patch.object(worker,"run_jasna_command",side_effect=official) as process:
                result = worker.process_jasna(profile)
            command = process.call_args.args[0]
            for key,value in (("--sd15-seed","826"),("--sd15-steps","28"),("--sd15-strength","0.55"),("--image-restoration-model-name","sd-15-jav")):
                self.assertEqual(command[command.index(key)+1],value)
            self.assertNotIn("--license-code",command)
            self.assertTrue(Path(result["path"]).is_file())
            self.assertEqual(source.read_bytes(),original)
            with patch.object(worker,"run_jasna_command",side_effect=official): renamed=worker.process_jasna(profile)
            self.assertNotEqual(result["path"],renamed["path"])
            self.assertEqual(source.read_bytes(),original)

    def test_video_paid_models_stay_in_official_program(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory)/"input.mp4";source.write_bytes(b"fixture")
            def official(command,cwd):
                Path(command[command.index("--output")+1]).write_bytes(b"result")
                return 0,"complete"
            with patch.object(worker,"run_jasna_command",side_effect=official) as process:
                worker.process_jasna({"input":str(source),"outputDirectory":str(Path(directory)/"out"),"executable":sys.executable,
                    "promptId":"abcdef12-1234-1234-1234-123456789abc","model":"ltx","secondary":"rtx-super-res","seed":99})
            command = process.call_args.args[0]
            self.assertEqual(command[command.index("--restoration-model-name")+1],"ltx")
            self.assertEqual(command[command.index("--secondary-restoration")+1],"rtx-super-res")
            self.assertEqual(command[command.index("--ltx-seed")+1],"99")
            self.assertNotIn("--sd15-steps",command)

    def test_process_logs_are_bounded(self):
        with patch.object(worker,"emit"):
            code, logs = worker.run_jasna_command([sys.executable,"-B","-c","print('x'*100000)"],Path(sys.executable).parent)
        self.assertEqual(code,0)
        self.assertLessEqual(len(logs.encode()),65536)
        self.assertTrue(logs.rstrip().endswith("x"))

    def test_missing_program_and_official_error_remain_visible(self):
        with tempfile.TemporaryDirectory() as directory:
            source=Path(directory)/"input.png";Image.new("RGB",(20,20)).save(source)
            profile={"input":str(source),"outputDirectory":str(Path(directory)/"out"),"executable":"","promptId":"12345678-1234-1234-1234-123456789abc"}
            with self.assertRaisesRegex(ValueError,"官方 Jasna"):
                worker.process_jasna(profile)
            profile["executable"]=sys.executable
            with patch.object(worker,"run_jasna_command",return_value=(1,"License required")):
                with self.assertRaisesRegex(RuntimeError,"License required"):
                    worker.process_jasna(profile)


    def test_ltx_rejects_unet_and_allows_auto_split(self):
        with self.assertRaisesRegex(ValueError,"LTX 局部增强"):
            worker.jasna_arguments({"model":"ltx","secondary":"unet-4x"})
        args = worker.jasna_arguments({"model":"ltx-4step","secondary":"unet-4x","cli":{"--ltx-auto-split":"12"}})
        self.assertIn("--ltx-auto-split",args)
        self.assertIn("ltx-4step",args)
        args=worker.jasna_arguments({"model":"basicvsrpp","cli":{"--ltx-auto-split":"12","--segments":"1-2"}})
        self.assertNotIn("--ltx-auto-split",args)

    def test_image_and_video_seeds_are_independent(self):
        profile={"seed":7,"model":"ltx-8step","cli":{"--ltx-seed":"99","--sd15-variants":"2","--sd15-freeu":False}}
        image=worker.jasna_arguments(profile,image=True)
        video=worker.jasna_arguments(profile)
        self.assertEqual(image[image.index("--sd15-seed")+1],"7")
        self.assertNotIn("--ltx-seed",image)
        self.assertEqual(video[video.index("--ltx-seed")+1],"99")
        self.assertNotIn("--sd15-seed",video)
        self.assertNotIn("--sd15-variants",video)
        self.assertNotIn("--no-sd15-freeu",video)

    def test_scene_detection_is_only_forwarded_to_basicvsrpp(self):
        for value,flag in ((True,"--scene-detection"),(False,"--no-scene-detection")):
            basic=worker.jasna_arguments({"model":"basicvsrpp","cli":{"--scene-detection":value}})
            self.assertIn(flag,basic)
            for model in ("ltx","ltx-basic","ltx-4step","ltx-8step","ltx-undistilled"):
                ltx=worker.jasna_arguments({"model":model,"cli":{"--scene-detection":value}})
                self.assertNotIn("--scene-detection",ltx);self.assertNotIn("--no-scene-detection",ltx)
        split=worker.jasna_arguments({"model":"ltx","cli":{"--scene-detection":True,"--ltx-auto-split":"12"}})
        self.assertNotIn("--scene-detection",split)

    def test_streaming_rejects_ltx_and_height_uses_discrete_values(self):
        with self.assertRaisesRegex(ValueError,"LTX 不支持流媒体"):
            worker.jasna_arguments({"model":"ltx"},operation="stream")
        for height in (1080,1440,2160):
            args=worker.jasna_arguments({"cli":{"--upscale":"span","--upscale-height":str(height)}})
            self.assertIn(str(height),args)
        with self.assertRaisesRegex(ValueError,"选项无效"):
            worker.jasna_arguments({"cli":{"--upscale":"span","--upscale-height":"1234"}})

    def test_video_ignores_invalid_image_fields(self):
        args = worker.jasna_arguments({"steps":"", "strength":"broken", "seed":"", "cli":{}})
        self.assertNotIn("--sd15-steps",args)
        self.assertNotIn("--ltx-seed",args)
        with self.assertRaisesRegex(ValueError,"步数"):
            worker.jasna_arguments({"steps":"", "cli":{}},image=True)

    def test_parameter_scope_and_negative_boolean(self):
        cli={"--fp16":False,"--scene-detection":False,"--ltx-fast":True,"--stream-port":"9000","--benchmark-video":"one.mp4\ntwo.mp4"}
        args=worker.jasna_arguments({"cli":cli})
        self.assertIn("--no-fp16",args)
        self.assertIn("--no-scene-detection",args)
        for key in ("--ltx-fast","--stream-port","--benchmark-video"):self.assertNotIn(key,args)
        args=worker.jasna_arguments({"cli":cli},operation="benchmark")
        self.assertEqual(args.count("--benchmark-video"),2)
        args=worker.jasna_arguments({"cli":cli},operation="stream")
        self.assertIn("--stream-port",args)

    def test_incompatible_modes_and_numeric_limits(self):
        for cli in ({"--segments":"1-2","--fmp4":True}, {"--segments":"1-2","--upscale":"span"},
                    {"--max-clip-size":"10","--temporal-overlap":"8"}, {"--sharpen":"NaN"},
                    {"--detection-score-threshold":"2"}, {"--batch-size":"1.5"}):
            with self.subTest(cli=cli), self.assertRaises(ValueError): worker.jasna_arguments({"cli":cli})
        with self.assertRaisesRegex(ValueError,"不支持"):
            worker.jasna_arguments({"cli":{"--arbitrary-shell-command":"x"}})

    def test_multiple_image_outputs_and_missing_variant(self):
        with tempfile.TemporaryDirectory() as directory:
            source=Path(directory)/"image.png";Image.new("RGB",(8,8)).save(source)
            profile={"input":str(source),"outputDirectory":str(Path(directory)/"out"),"executable":sys.executable,
                     "promptId":"abcdef12-1234-1234-1234-123456789abc","cli":{"--sd15-variants":"2","--sd15-freeu":False}}
            def official(command,cwd):
                output=Path(command[command.index("--output")+1])
                for i in (1,2): Image.new("RGB",(8,8)).save(output.with_stem(output.stem+f"_v{i}"))
                self.assertIn("--no-sd15-freeu",command)
                return 0,"No mosaics detected; writing input unchanged"
            with patch.object(worker,"run_jasna_command",side_effect=official): result=worker.process_jasna(profile)
            self.assertEqual(len(result["paths"]),2);self.assertTrue(result["unchanged"])
            self.assertEqual(result["path"],result["paths"][0])
            Path(result["paths"][1]).unlink()
            profile["resume"]=True
            with patch.object(worker,"run_jasna_command",return_value=(0,"done")),self.assertRaisesRegex(RuntimeError,"全部结果"):
                worker.process_jasna(profile)

    def test_folder_stream_benchmark_and_queries(self):
        with tempfile.TemporaryDirectory() as directory:
            source=Path(directory)/"inputs";source.mkdir();Image.new("RGB",(8,8)).save(source/"a.png")
            profile={"input":str(source),"outputDirectory":str(Path(directory)/"out"),"executable":sys.executable,
                     "promptId":"abcdef12-1234-1234-1234-123456789abc","cli":{"--output-pattern":"{original}_out"}}
            def folder(command,cwd):
                output=Path(command[command.index("--output")+1])
                Image.new("RGB",(8,8)).save(output)
                return 0,"done"
            with patch.object(worker,"run_jasna_command",side_effect=folder):result=worker.process_jasna(profile)
            self.assertTrue(Path(result["path"]).is_dir());self.assertEqual(len(result["paths"]),1)
            profile["operation"]="stream"
            with self.assertRaisesRegex(ValueError,"单个视频"):worker.process_jasna(profile)
            source=Path(directory)/"a.mp4";source.write_bytes(b"fixture");profile["input"]=str(source)
            for operation,flag in (("stream","--stream"),("benchmark","--benchmark"),("help","--help"),("version","--version"),("activation-status","--activation-status")):
                profile["operation"]=operation
                with patch.object(worker,"run_jasna_command",return_value=(0,"official")) as process:
                    result=worker.process_jasna(profile)
                self.assertIn(flag,process.call_args.args[0]);self.assertNotIn("--output",process.call_args.args[0])
                self.assertEqual(result["paths"],[])
            profile.update(operation="activate",licenseCode="private-key",online=True)
            with patch.object(worker,"run_jasna_command",return_value=(0,"activated private-key")) as process:
                result=worker.process_jasna(profile)
            self.assertIn("--online",process.call_args.args[0]);self.assertNotIn("private-key",result["log"])

    def test_every_schema_field_has_a_cli_route(self):
        self.assertEqual(len(worker.JASNA_SCHEMA),71)
        for field in worker.JASNA_SCHEMA:
            flag=field["flag"]
            if flag=="--secondary-restoration": value="none"
            elif flag=="--restoration-model-name": value="basicvsrpp"
            elif field["type"]=="boolean":value=True
            elif "choices" in field:value=field["choices"][0]
            elif field["default"] not in (None,""):value=field["default"]
            elif field["type"] in ("integer","number"):value=max(field.get("min",1),1)
            else:value="fixture"
            profile={"cli":{flag:value}}
            if flag.startswith("--ltx-"):profile["model"]="ltx"
            if flag.startswith("--rtx-"):profile["secondary"]="rtx-super-res"
            if flag.startswith("--tvai-"):profile["secondary"]="tvai"
            if flag in ("--upscale-height","--upscale-strength"):profile["cli"]["--upscale"]="span"
            if flag.startswith("--upscale-rtx-"):profile["cli"]["--upscale"]="rtx-super-res"
            if flag.startswith("--upscale-dlss5-"):profile["cli"]["--upscale"]="dlss5"
            if flag=="--temporal-overlap":profile["cli"][flag]=8
            if flag=="--max-clip-size":profile["cli"][flag]=90
            operation="stream" if field["scope"]=="stream" else "benchmark" if field["scope"]=="benchmark" else "process"
            with self.subTest(flag=flag):
                args=worker.jasna_arguments(profile,image=field["scope"]=="image",folder=field["scope"]=="folder",operation=operation)
                if flag in ("--post-export-action","--post-export-command","--post-export-video-command"): self.assertNotIn(flag,args)
                else: self.assertIn(flag,args)

    def test_output_conflict_policies_and_input_protection(self):
        with tempfile.TemporaryDirectory() as directory:
            source=Path(directory)/"source.png";Image.new("RGB",(8,8)).save(source)
            output=Path(directory)/"source_restored.png";output.write_bytes(b"old")
            def official(command,cwd):
                Image.new("RGB",(8,8),(1,2,3)).save(Path(command[command.index("--output")+1]));return 0,"done"
            profile={"input":str(source),"outputDirectory":directory,"executable":sys.executable,"promptId":"conflict-job"}
            with patch.object(worker,"run_jasna_command",side_effect=official) as run:
                skipped=worker.process_jasna({**profile,"fileConflict":"skip"});self.assertTrue(skipped["skipped"]);run.assert_not_called()
                renamed=worker.process_jasna({**profile,"fileConflict":"auto_rename"});self.assertNotEqual(renamed["path"],str(output));self.assertEqual(output.read_bytes(),b"old")
                replaced=worker.process_jasna({**profile,"fileConflict":"overwrite"});self.assertEqual(replaced["path"],str(output));self.assertNotEqual(output.read_bytes(),b"old")
            named=worker.jasna_plan({**profile,"cli":{"--output-pattern":"{original}_chosen.mp4"}})
            self.assertEqual(Path(named["path"]).name,"source_chosen.png")
            with self.assertRaisesRegex(ValueError,"覆盖输入"):
                worker.jasna_plan({**profile,"sameAsInput":True,"fileConflict":"overwrite","cli":{"--output-pattern":"{original}.png"}})
            with self.assertRaisesRegex(ValueError,"目录"):
                worker.jasna_plan({**profile,"cli":{"--output-pattern":"../escape"}})

    def test_stale_progress_ask_skip_restart_and_encoding_reuse(self):
        with tempfile.TemporaryDirectory() as directory:
            source=Path(directory)/"video.mp4";source.write_bytes(b"video")
            profile={"input":str(source),"outputDirectory":directory,"stateDirectory":str(Path(directory)/"state"),"executable":sys.executable,"jobId":"one","model":"ltx","cli":{"--ltx-seed":"7"}}
            original=worker.jasna_plan(profile);worker.jasna_write_manifest(original,"running")
            resumed=worker.jasna_plan(profile);self.assertTrue(resumed["resume"]);self.assertEqual(resumed["work"],original["work"])
            encoding=worker.jasna_plan({**profile,"cli":{"--ltx-seed":"7","--cq":"22"}});self.assertTrue(encoding["resume"])
            image_seed=worker.jasna_plan({**profile,"seed":999});self.assertTrue(image_seed["resume"])
            changed={**profile,"cli":{"--ltx-seed":"9"}}
            asked=worker.jasna_plan(changed);self.assertTrue(asked["stale"]);self.assertNotIn("manifest",asked)
            skipped=worker.jasna_plan({**changed,"outdatedProgress":"skip"});self.assertTrue(skipped["skipped"])
            restarted=worker.jasna_plan({**changed,"staleDecision":"start_over"});self.assertNotEqual(restarted["work"],original["work"])
            self.assertTrue(Path(original["manifest"]).is_file(),"restart planning preserves old metadata")
            source.write_bytes(b"changed");self.assertTrue(worker.jasna_plan(profile)["stale"])

    def test_queue_action_is_not_forwarded_and_runs_only_explicitly(self):
        args=worker.jasna_arguments({"cli":{"--post-export-action":"command","--post-export-command":"test-command"}})
        self.assertNotIn("--post-export-action",args);self.assertNotIn("test-command",args)
        with patch.object(worker,"run_jasna_command",return_value=(0,"done")) as run:
            worker.process_jasna({"executable":sys.executable,"operation":"queue-complete","action":"none"});run.assert_not_called()
            worker.process_jasna({"executable":sys.executable,"operation":"queue-complete","action":"command","command":"test-command"})
            self.assertEqual(run.call_count,1);self.assertIn("test-command",run.call_args.args[0])

    def test_video_command_receives_a_real_log_and_quoted_paths(self):
        with tempfile.TemporaryDirectory() as directory:
            source=Path(directory)/"video source.mp4";source.write_bytes(b"video")
            calls=[]
            def official(command,cwd):
                calls.append(command)
                if "--output" in command:
                    self.assertNotIn("--post-export-video-command",command)
                    output=Path(command[command.index("--output")+1]);output.write_bytes(b"result");return 0,"model log"
                expanded=command[-1]
                self.assertNotIn("{input}",expanded);self.assertNotIn("{log}",expanded)
                self.assertIn("video source.mp4",expanded)
                self.assertTrue(list(Path(directory).glob("*.log")))
                return 0,"command log"
            with patch.object(worker,"run_jasna_command",side_effect=official):
                result=worker.process_jasna({"input":str(source),"outputDirectory":directory,"executable":sys.executable,"promptId":"video-command","cli":{"--post-export-video-command":"echo {input} {output} {log}"}})
            self.assertEqual(len(calls),2);self.assertIn("command log",result["log"])

    def test_model_presence_requires_the_actual_bundle_files(self):
        with tempfile.TemporaryDirectory() as directory:
            executable=Path(directory)/"jasna.exe";executable.write_bytes(b"fixture")
            profile={"executable":str(executable),"operation":"models","model":"ltx"}
            sd=executable.parent/"model_weights/sd-15-jav";sd.mkdir(parents=True)
            (sd/"sd15-200000.ckpt.enc").write_bytes(b"weights")
            self.assertFalse(worker.process_jasna(profile)["models"][0]["installed"])
            (sd/"unet").mkdir();(sd/"unet/config.json").write_text("{}")
            self.assertTrue(worker.process_jasna(profile)["models"][0]["installed"])
            self.assertFalse(worker.process_jasna(profile)["models"][1]["installed"])
            (sd.parent/"rfdetr-v6.onnx").write_bytes(b"detector")
            (sd.parent/"lada_mosaic_detection_model_v4_fast.pt").write_bytes(b"detector")
            self.assertEqual(worker.process_jasna(profile)["detectionModels"],["lada-yolo-v4","rfdetr-v6"])
            custom=Path(directory)/"custom.pth";custom.write_bytes(b"custom model")
            self.assertTrue(worker.process_jasna({**profile,"model":"basicvsrpp","cli":{"--restoration-model-path":str(custom)}})["models"][1]["installed"])

    def test_interactive_preview_cache_and_selective_save(self):
        with tempfile.TemporaryDirectory() as directory:
            source=Path(directory)/"image.png";Image.new("RGB",(8,8)).save(source)
            profile={"executable":sys.executable,"operation":"image-preview","input":str(source),"seed":7,"cli":{},"outputDirectory":str(Path(directory)/"output"),"stateDirectory":str(Path(directory)/"state")}
            def official(command,cwd):
                Image.new("RGB",(8,8),(1,2,3)).save(Path(command[command.index("--output")+1]));return 0,"done"
            with patch.object(worker,"run_jasna_command",side_effect=official) as run:
                first=worker.process_jasna(profile);same=worker.process_jasna(profile);self.assertEqual(run.call_count,1);self.assertEqual(first["path"],same["path"])
                other=worker.process_jasna({**profile,"seed":8});self.assertNotEqual(first["cacheKey"],other["cacheKey"])
            self.assertFalse(Path(profile["outputDirectory"]).exists(),"generating does not export unselected candidates")
            saved=worker.process_jasna({**profile,"operation":"save-preview","cacheKey":first["cacheKey"]})
            self.assertEqual(Path(saved["path"]).read_bytes(),Path(first["path"]).read_bytes())
            self.assertTrue(Path(other["path"]).is_file(),"unselected candidates stay in the preview cache")
            destination=Path(saved["path"]);destination.write_bytes(b"old export")
            def interrupted_copy(source,target):
                Path(target).write_bytes(b"partial");raise OSError("disk full")
            with patch.object(worker.shutil,"copy2",side_effect=interrupted_copy),self.assertRaises(OSError):
                worker.process_jasna({**profile,"operation":"save-preview","cacheKey":first["cacheKey"],"fileConflict":"overwrite"})
            self.assertEqual(destination.read_bytes(),b"old export")
            self.assertFalse(list(destination.parent.glob("*.tmp")))
            with self.assertRaisesRegex(ValueError,"编号"):
                worker.process_jasna({**profile,"operation":"save-preview","cacheKey":"../../input"})
            with self.assertRaisesRegex(ValueError,"编号"):
                worker.process_jasna({**profile,"operation":"delete-preview","cacheKey":"../../input"})
            remove = {**profile,"operation":"delete-preview","cacheKey":first["cacheKey"]}
            worker.process_jasna(remove)
            worker.process_jasna(remove)
            self.assertFalse(Path(first["path"]).exists())
            self.assertTrue(Path(other["path"]).is_file())
            self.assertTrue(source.is_file())
            self.assertEqual(destination.read_bytes(),b"old export")
            with patch.object(worker,"run_jasna_command",side_effect=official) as run:
                worker.process_jasna(profile)
                self.assertEqual(run.call_count,1,"deleted candidates must be regenerated")

    def test_failed_preview_is_never_reused_as_a_completed_candidate(self):
        with tempfile.TemporaryDirectory() as directory:
            source=Path(directory)/"input.png";Image.new("RGB",(8,8)).save(source)
            profile={"executable":sys.executable,"operation":"image-preview","input":str(source),"stateDirectory":str(Path(directory)/"state"),"outputDirectory":directory,"cli":{}}
            def failed(command,cwd):
                Path(command[command.index("--output")+1]).write_bytes(b"partial");return 1,"stopped"
            with patch.object(worker,"run_jasna_command",side_effect=failed),self.assertRaisesRegex(RuntimeError,"失败"):
                worker.process_jasna(profile)
            self.assertFalse(any(path for path in (Path(directory)/"state/image-previews").glob("*.png") if not path.name.endswith(".partial.png")))
            def complete(command,cwd):
                Image.new("RGB",(8,8)).save(Path(command[command.index("--output")+1]));return 0,"done"
            with patch.object(worker,"run_jasna_command",side_effect=complete) as run:
                result=worker.process_jasna(profile);self.assertEqual(run.call_count,1);self.assertTrue(Path(result["path"]).is_file())

    def test_decoder_goes_through_environment_not_a_fake_cli_flag(self):
        with tempfile.TemporaryDirectory() as directory:
            source=Path(directory)/"video.mp4";source.write_bytes(b"fixture")
            def official(command,cwd,**kwargs):
                Path(command[command.index("--output")+1]).write_bytes(b"result")
                self.assertEqual(kwargs["environment"]["JASNA_DECODE_BACKEND"],"pyav-sw");self.assertNotIn("--decoder",command)
                return 0,"done"
            with patch.object(worker,"run_jasna_command",side_effect=official):
                worker.process_jasna({"executable":sys.executable,"input":str(source),"outputDirectory":directory,"promptId":"decode","decoder":"pyav-sw"})


def model_checks(engine_filter=None):
    import base64
    import subprocess
    import time
    root = Path(__file__).resolve().parents[1]
    environments = json.loads((root / "assets/scheme-tests/environments.json").read_text())
    source = (root / "frontend/src-tauri/src/scheme_test.py").read_bytes()
    image = Image.new("RGBA", (160,120), (100,140,170,255))
    image.paste((0,0,0,0), (65,45,80,60))
    buffer = io.BytesIO()
    image.save(buffer, "PNG")
    original = np.asarray(image)
    selected = worker.selected_mask(image, [{"box":[40,30,100,85]}])
    failures = []
    for engine, environment in environments.items():
        if engine == "jasna":
            continue
        if engine_filter and engine != engine_filter:
            continue
        data = {"profile":{**environment,"engine":engine,"seed":1},
                "image":base64.b64encode(buffer.getvalue()).decode(),"regions":[{"box":[40,30,100,85]}]}
        bootstrap = 'import sys; source=sys.stdin.buffer.read(int(sys.stdin.buffer.readline()));exec(compile(source,"<scheme-test>","exec"))'
        payload = str(len(source)).encode()+b"\n"+source+json.dumps(data).encode()
        started = time.monotonic()
        result = subprocess.run([environment["python"],"-X","utf8","-u","-c",bootstrap], input=payload,
                                cwd=environment["project"], capture_output=True, timeout=180)
        messages = [json.loads(line) for line in result.stdout.decode("utf-8",errors="replace").splitlines() if line.startswith("{")]
        last = messages[-1] if messages else {"type":"error","value":result.stderr.decode("utf-8",errors="replace")[-1600:]}
        report = {"engine":engine,"seconds":round(time.monotonic()-started,2),"type":last["type"]}
        if last["type"] == "result":
            value = last["value"]
            output = np.asarray(Image.open(io.BytesIO(base64.b64decode(value["image"]))))
            report["alphaMatches"] = bool(np.array_equal(output[:,:,3],original[:,:,3]))
            if engine != "hentai":
                report["outsideChangedPixels"] = int(np.any(output!=original,axis=2)[~selected].sum())
            if not report["alphaMatches"] or report.get("outsideChangedPixels",0): failures.append(engine)
        else:
            report["error"] = last["value"]
            failures.append(engine)
        print(json.dumps(report,ensure_ascii=True),flush=True)
    if failures: raise RuntimeError("Model checks failed: " + ", ".join(failures))

if __name__ == "__main__":
    if "--models" in sys.argv:
        import argparse
        parser = argparse.ArgumentParser()
        parser.add_argument("--models", action="store_true")
        parser.add_argument("--engine", choices=["aletheia","deepcreampy","hentai","codeformer","lada"])
        options = parser.parse_args()
        model_checks(options.engine)
    else: unittest.main()
