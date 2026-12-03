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
    def test_worker_events_remain_json_lines_with_concurrent_progress(self):
        class YieldingOutput(io.StringIO):
            def write(self,text):
                count=super().write(text)
                if text!="\n":worker.time.sleep(.001)
                return count
        output=YieldingOutput()
        threads=[worker.threading.Thread(target=lambda index=index:[worker.emit("status",str(index)+":"+str(item),output) for item in range(20)]) for index in range(4)]
        for thread in threads:thread.start()
        for thread in threads:thread.join()
        events=[json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual(len(events),80)
        self.assertEqual(len({event["value"] for event in events}),80)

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

class JasnaAlphaContracts(unittest.TestCase):
    def test_native_outputs_preserve_transparency_for_single_batch_and_previews(self):
        for operation in ("process","batch","image-preview","image-preview-batch"):
            with self.subTest(operation=operation),tempfile.TemporaryDirectory() as directory:
                root=Path(directory);source=root/"input.png"
                pixels=np.full((8,12,4),(22,44,66,255),dtype=np.uint8)
                pixels[:,:,3]=np.tile(np.array([0,1,64,127,254,255],dtype=np.uint8),2)
                Image.fromarray(pixels).save(source);source_bytes=source.read_bytes()
                profile={"executable":sys.executable,"input":str(source),"operation":operation,"seed":111,"jobId":"alpha-test",
                         "stateDirectory":str(root/"state"),"outputDirectory":str(root/"output"),
                         "cli":{"--sd15-variants":"2"}}
                if operation=="batch":
                    second=root/"second.png";second.write_bytes(source_bytes)
                    profile["jobs"]=[{"id":"one","input":str(source)},{"id":"two","input":str(second)}]
                def official(command,cwd,**kwargs):
                    inputs=Path(command[command.index("--input")+1]);output=Path(command[command.index("--output")+1])
                    files=sorted(inputs.iterdir()) if inputs.is_dir() else [inputs]
                    count=int(command[command.index("--sd15-variants")+1])
                    for index,path in enumerate(files):
                        target=output/path.name if inputs.is_dir() else output
                        if kwargs.get("on_line"):kwargs["on_line"](f"[{index+1}/{len(files)}] Processing {path.name} -> {target.name}")
                        for result in worker.jasna_variant_paths(target,count):
                            with Image.open(path) as image:size=image.size
                            Image.new("RGB",size,(77,88,99)).save(result)
                    return 0,"official"
                with patch.object(worker,"run_jasna_command",side_effect=official),patch.object(worker,"emit"):
                    result=worker.process_jasna(profile)
                items=result["items"] if operation=="batch" else [result]
                self.assertTrue(all("error" not in item for item in items))
                for item in items:
                    for path in item["paths"]:
                        with Image.open(path) as image:after=np.asarray(image.convert("RGBA"))
                        np.testing.assert_array_equal(after[:,:,3],pixels[:,:,3])
                        np.testing.assert_array_equal(after[pixels[:,:,3]==0],pixels[pixels[:,:,3]==0])
                        self.assertTrue(np.all(after[pixels[:,:,3]>0,:3]==[77,88,99]))
                self.assertEqual(source.read_bytes(),source_bytes)
                if operation.startswith("image-preview"):
                    # Old cached RGB candidates can recover alpha without invoking the model.
                    for path in result["paths"]:
                        with Image.open(path) as image:rgb=image.convert("RGB")
                        rgb.save(path);rgb.close()
                    with patch.object(worker,"run_jasna_command") as process:
                        cached=worker.process_jasna(profile)
                    process.assert_not_called()
                    for path in cached["paths"]:
                        with Image.open(path) as image:np.testing.assert_array_equal(np.asarray(image)[:,:,3],pixels[:,:,3])

    def test_gray_and_palette_alpha_masks_are_preserved(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            for mode in ("LA","P"):
                with self.subTest(mode=mode):
                    source=root/(mode+".png");output=root/(mode+"-result.png")
                    if mode=="LA":image=Image.fromarray(np.array([[[33,0],[44,128],[55,255]]],dtype=np.uint8),"LA")
                    else:
                        image=Image.fromarray(np.array([[0,1,2]],dtype=np.uint8),"P")
                        image.putpalette([20,30,40,50,60,70,80,90,100]+[0]*759);image.info["transparency"]=bytes([0,128,255])
                    image.save(source)
                    with Image.open(source) as image:before=np.asarray(image.convert("RGBA"))
                    Image.new("RGB",(3,1),"red").save(output)
                    worker.jasna_preserve_image_alpha(source,[output])
                    with Image.open(output) as image:after=np.asarray(image)
                    np.testing.assert_array_equal(after[:,:,3],before[:,:,3]);np.testing.assert_array_equal(after[0,0],before[0,0])
                    self.assertTrue((after[0,1:,:3]==[255,0,0]).all())
                    first=output.read_bytes();worker.jasna_preserve_image_alpha(source,[output]);self.assertEqual(output.read_bytes(),first)

    def test_opaque_outputs_are_not_reencoded_and_size_mismatch_is_visible(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);source=root/"source.png";output=root/"result.png"
            Image.new("RGB",(4,3),"white").save(source);Image.new("RGB",(4,3),"red").save(output)
            first=output.read_bytes();worker.jasna_preserve_image_alpha(source,[output]);self.assertEqual(output.read_bytes(),first)
            Image.new("RGBA",(3,4),(1,2,3,128)).save(source)
            with self.assertRaisesRegex(ValueError,"尺寸"):worker.jasna_preserve_image_alpha(source,[output])
            self.assertEqual(output.read_bytes(),first);self.assertFalse(list(root.glob("*.tmp")))


class JasnaContracts(unittest.TestCase):
    def test_scheme_image_keeps_official_result_without_hard_mask_edges(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);image=Image.new("RGBA",(30,20),(40,50,60,123));encoded=io.BytesIO();image.save(encoded,"PNG")
            generated=root/"generated.png";Image.new("RGB",image.size,"red").save(generated)
            data={"image":worker.base64.b64encode(encoded.getvalue()).decode(),"regions":[{"box":[2,3,9,11]}],
                  "profile":{"engine":"jasna","operation":"scheme-image","executable":sys.executable,"stateDirectory":str(root/"state"),
                             "seed":111,"steps":30,"strength":.5,"cli":{"--sd15-freeu":False,"--detection-score-threshold":"0.2"}}}
            with patch.object(worker,"jasna_preview",return_value={"path":str(generated),"log":"official"}) as preview:
                output=io.StringIO()
                with contextlib.redirect_stdout(output):worker.run(data)
                value=json.loads(output.getvalue())["value"]
                result=np.asarray(Image.open(io.BytesIO(worker.base64.b64decode(value["image"]))))
                original=np.asarray(image)
                np.testing.assert_array_equal(result[:,:,3],original[:,:,3])
                np.testing.assert_array_equal(result[:,:,:3],np.broadcast_to([255,0,0],result[:,:,:3].shape))
                profile=preview.call_args.args[0];self.assertEqual(profile["seed"],111);self.assertEqual(profile["steps"],30)
                self.assertEqual(profile["strength"],.5);self.assertFalse(profile["cli"]["--sd15-freeu"])
                source=Path(profile["input"]);stamp=source.stat().st_mtime_ns
                worker.jasna_scheme_image(data);self.assertEqual(source.stat().st_mtime_ns,stamp)

    def test_scheme_image_rejects_multiple_candidates_before_starting(self):
        encoded=io.BytesIO();Image.new("RGBA",(12,10),"white").save(encoded,"PNG")
        data={"image":worker.base64.b64encode(encoded.getvalue()).decode(),"regions":[],"profile":{"cli":{"--sd15-variants":"2"}}}
        with patch.object(worker,"jasna_preview") as preview:
            with self.assertRaisesRegex(ValueError,"变体数量"):worker.jasna_scheme_image(data)
            preview.assert_not_called()

    def test_scheme_image_without_masks_uses_auto_detection_and_preserves_alpha(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);original=Image.new("RGBA",(12,10),(40,50,60,123));original.putpixel((0,0),(4,5,6,0))
            encoded=io.BytesIO();original.save(encoded,"PNG")
            generated=root/"generated.png";Image.new("RGB",original.size,"red").save(generated)
            data={"image":worker.base64.b64encode(encoded.getvalue()).decode(),"regions":[],"profile":{"seed":111,"stateDirectory":str(root/"state")}}
            with patch.object(worker,"jasna_preview",return_value={"path":str(generated),"log":"automatic"}) as preview:
                value=worker.jasna_scheme_image(data)
            preview.assert_called_once()
            pixels=np.asarray(Image.open(io.BytesIO(worker.base64.b64decode(value["image"]))))
            before=np.asarray(original);opaque=before[:,:,3]>0
            np.testing.assert_array_equal(pixels[opaque,:3],np.broadcast_to([255,0,0],pixels[opaque,:3].shape))
            np.testing.assert_array_equal(pixels[:,:,3],before[:,:,3]);np.testing.assert_array_equal(pixels[~opaque],before[~opaque])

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

    def test_model_paths_and_automatic_values_match_selected_models(self):
        with tempfile.TemporaryDirectory() as directory:
            executable = Path(directory) / "jasna-windows-nvidia" / "jasna.exe"
            executable.parent.mkdir()
            executable.write_bytes(b"fixture")
            profile = {"executable": str(executable), "model": "basicvsrpp"}
            result = worker.jasna_models(profile)
            root = executable.parent / "model_weights"
            self.assertEqual(result["defaults"]["detectionBatchSize"], 4)
            self.assertEqual(result["defaults"]["restorationPath"], str(root / "lada_mosaic_restoration_model_generic_v1.2.pth"))
            self.assertEqual(result["models"][0]["path"], str(root / "sd-15-jav"))
            self.assertEqual(result["models"][2]["downloadPage"], "https://huggingface.co/Kruk2/ltx-restore/tree/0.12.1")
            custom = worker.jasna_models({**profile, "model": "ltx-basic", "cli": {"--restoration-model-path": "custom-ltx"}})
            self.assertEqual(custom["defaults"]["restorationPath"], str(executable.parent / "custom-ltx"))
            self.assertEqual(custom["models"][2]["path"], custom["defaults"]["restorationPath"])
            self.assertIn("vae-encoder-half.safetensors.enc", custom["models"][2]["missing"])
            self.assertIn("vae-decoder-max.safetensors.enc", custom["models"][2]["missing"])
            amd = worker.jasna_models({**profile, "executable": str(Path(directory) / "jasna-windows-amd" / "jasna.exe")})
            self.assertEqual(amd["defaults"]["detectionBatchSize"], 8)
            for model in result["models"]:
                self.assertTrue(model["downloadPage"].startswith("https://huggingface.co/"))

    def test_detector_catalog_and_verified_download(self):
        with tempfile.TemporaryDirectory() as directory:
            executable = Path(directory) / "jasna.exe"
            executable.write_bytes(b"fixture")
            profile = {"executable": str(executable), "operation": "download-detector", "detector": "rfdetr-v6-large"}
            catalog = worker.jasna_detection_catalog(profile)
            large = next(model for model in catalog if model["name"] == "rfdetr-v6-large")
            self.assertFalse(large["installed"])
            self.assertEqual(large["filename"], "rfdetr-v6-large.onnx")
            self.assertIn("zelefans-vr-yolo-v2", [model["name"] for model in catalog])
            content = b"fixture detector weights"
            artifact = (large["downloadUrl"], len(content), worker.hashlib.sha256(content).hexdigest())
            with (patch.dict(worker.JASNA_DETECTOR_DOWNLOADS, {large["filename"]: artifact}),
                  patch.object(worker.urllib.request, "urlopen", return_value=io.BytesIO(content)) as request,
                  patch.object(worker, "emit") as progress):
                result = worker.process_jasna(profile)
                self.assertEqual(Path(result["path"]).read_bytes(), content)
                self.assertIn("rfdetr-v6-large", result["detectionModels"])
                self.assertTrue(next(model for model in result["detectionCatalog"] if model["name"] == "rfdetr-v6-large")["installed"])
                self.assertEqual(request.call_args.args[0].full_url, large["downloadUrl"])
                phases = [json.loads(call.args[1])["phase"] for call in progress.call_args_list]
                self.assertEqual(phases[0], "connecting")
                self.assertEqual(phases[-1], "verifying")
                worker.run({"profile": {**profile, "engine": "jasna"}, "cancelPath": str(Path(directory) / "cancel")})
                self.assertEqual(progress.call_args.args[0], "result")
                self.assertEqual(progress.call_args.args[1]["path"], result["path"])
                self.assertEqual(request.call_count, 1)
            weights = Path(result["path"]).parent
            (weights / "lada_vr_mosaic_detection_model_v2_accurate.pt").write_bytes(content)
            self.assertIn("zelefans-vr-yolo-v2", worker.jasna_models(profile)["detectionModels"])
            (weights / "rfdetr-v6.pt").write_bytes(content)
            Path(result["path"]).unlink()
            self.assertEqual(next(model for model in worker.jasna_detection_catalog(profile)
                                  if model["name"] == "rfdetr-v6-large")["filename"], "rfdetr-v6-large.pt")

    def test_detector_download_failure_and_cancellation_leave_no_installed_file(self):
        for failure in ("truncated", "checksum", "cancelled"):
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as directory:
                executable = Path(directory) / "jasna.exe"
                executable.write_bytes(b"fixture")
                marker = Path(directory) / "cancel"
                profile = {"executable": str(executable), "operation": "download-detector", "detector": "rfdetr-v6-large"}
                model = next(model for model in worker.jasna_detection_catalog(profile) if model["name"] == profile["detector"])
                content = b"fixture weights"
                artifact = (model["downloadUrl"], len(content), worker.hashlib.sha256(content).hexdigest())

                class Response(io.BytesIO):
                    def read(self, size):
                        data = super().read(size)
                        if failure == "cancelled": marker.touch()
                        return data

                body = content[:-1] if failure == "truncated" else content.upper() if failure == "checksum" else content
                with (patch.dict(worker.JASNA_DETECTOR_DOWNLOADS, {model["filename"]: artifact}),
                      patch.object(worker.urllib.request, "urlopen", return_value=Response(body)),
                      patch.object(worker, "emit")):
                    with self.assertRaises((ValueError, RuntimeError)):
                        worker.process_jasna(profile, marker)
                self.assertFalse(Path(model["path"]).exists())
                self.assertFalse(list(Path(model["path"]).parent.glob("*.download")))
                with self.assertRaisesRegex(ValueError, "检测模型"):
                    worker.process_jasna({**profile, "detector": "../escape"})

    def test_detector_download_reports_transfer_speed_and_stalls(self):
        with tempfile.TemporaryDirectory() as directory:
            executable = Path(directory) / "jasna.exe"
            executable.write_bytes(b"fixture")
            profile = {"executable": str(executable), "detector": "rfdetr-v6-large"}
            content = b"fixture weights"

            class Response(io.BytesIO):
                def read(self, size):
                    worker.time.sleep(.55)
                    return super().read(size)

            artifact = ("https://fixture.invalid/weights", len(content), worker.hashlib.sha256(content).hexdigest())
            with (patch.dict(worker.JASNA_DETECTOR_DOWNLOADS, {"rfdetr-v6-large.onnx": artifact}),
                  patch.object(worker.urllib.request, "urlopen", return_value=Response(content)),
                  patch.object(worker, "emit") as emit):
                worker.jasna_download_detector(profile)
            progress = [json.loads(call.args[1]) for call in emit.call_args_list if call.args[0] == "status"]
            self.assertTrue(any(row["phase"] == "downloading" and row["bytesPerSecond"] == 0 for row in progress))
            self.assertTrue(any(row["bytesPerSecond"] > 0 and row["downloaded"] == len(content) for row in progress))
            self.assertTrue(all(row["total"] == len(content) for row in progress))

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

    def test_interactive_variants_share_one_run_and_reuse_individual_caches(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);source=root/"image.png";Image.new("RGB",(8,8)).save(source)
            profile={"executable":sys.executable,"operation":"image-preview-batch","input":str(source),"seed":111,
                     "cli":{"--sd15-variants":"3"},"stateDirectory":str(root/"state")}
            def official(command,cwd):
                count=int(command[command.index("--sd15-variants")+1]);seed=int(command[command.index("--sd15-seed")+1])
                for index,path in enumerate(worker.jasna_variant_paths(Path(command[command.index("--output")+1]),count)):
                    Image.new("RGB",(8,8),(seed%256,index,0)).save(path)
                return 0,"done"
            with patch.object(worker,"run_jasna_command",side_effect=official) as run:
                first=worker.process_jasna(profile);self.assertEqual(run.call_count,1);self.assertEqual(first["generated"],3)
                self.assertEqual(run.call_args.args[0][run.call_args.args[0].index("--sd15-variants")+1],"3")
                self.assertEqual([item["seed"] for item in first["candidates"]],[111,112,113])
                self.assertEqual(len({item["cacheKey"] for item in first["candidates"]}),3)
                self.assertTrue(all(Path(item["path"]).is_file() for item in first["candidates"]))
                repeated=worker.process_jasna(profile);self.assertEqual(repeated["paths"],first["paths"]);self.assertEqual(repeated["generated"],0);self.assertEqual(run.call_count,1)
                single=worker.process_jasna({**profile,"operation":"image-preview","seed":112})
                self.assertEqual(single["cacheKey"],first["candidates"][1]["cacheKey"]);self.assertEqual(run.call_count,1)
                shifted=worker.process_jasna({**profile,"seed":112});self.assertEqual(run.call_count,2);self.assertEqual(shifted["generated"],1)
                command=run.call_args.args[0]
                self.assertEqual(command[command.index("--sd15-seed")+1],"114")
                self.assertEqual(command[command.index("--sd15-variants")+1],"1")
                self.assertEqual([item["seed"] for item in shifted["candidates"]],[112,113,114])
            saved=worker.process_jasna({**profile,"operation":"save-preview","outputDirectory":str(root/"exports"),"cacheKey":first["candidates"][1]["cacheKey"]})
            self.assertTrue(Path(saved["path"]).is_file())
            self.assertEqual(list((root/"state/image-previews").glob("*.partial*.png")),[])

    def test_interactive_variants_check_count_and_last_seed_boundaries(self):
        with tempfile.TemporaryDirectory() as directory:
            source=Path(directory)/"image.png";Image.new("RGB",(8,8)).save(source)
            profile={"executable":sys.executable,"input":str(source),"stateDirectory":str(Path(directory)/"state"),"seed":4294967293,"cli":{"--sd15-variants":"3"}}
            def official(command,cwd):
                for path in worker.jasna_variant_paths(Path(command[command.index("--output")+1]),3):Image.new("RGB",(8,8)).save(path)
                return 0,"done"
            with patch.object(worker,"run_jasna_command",side_effect=official):
                value=worker.jasna_preview_batch(profile)
            self.assertEqual([item["seed"] for item in value["candidates"]],[4294967293,4294967294,4294967295])
            with patch.object(worker,"run_jasna_command") as run:
                for count,seed in ((0,0),(9,0),(1.5,0),(3,4294967295),(1,-1),(1,4294967296)):
                    with self.subTest(count=count,seed=seed),self.assertRaises(ValueError):
                        worker.jasna_preview_batch({**profile,"seed":seed,"cli":{"--sd15-variants":str(count)}})
                run.assert_not_called()

    def test_preview_reuses_results_when_only_non_result_settings_change(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);source=root/"image.png";Image.new("RGB",(8,8)).save(source)
            profile={"executable":sys.executable,"input":str(source),"seed":111,"cli":{"--sd15-variants":"2"},"stateDirectory":str(root/"state")}
            def official(command,cwd):
                for path in worker.jasna_variant_paths(Path(command[command.index("--output")+1]),2):Image.new("RGB",(8,8)).save(path)
                return 0,"done"
            with patch.object(worker,"run_jasna_command",side_effect=official) as run:
                first=worker.jasna_preview_batch(profile)
                unrelated={**profile,"model":"ltx","decoder":"pyav-sw","fileConflict":"overwrite","outputDirectory":str(root/"different-export"),
                           "cli":{**profile["cli"],"--device":"cuda:1","--batch-size":"8","--log-level":"debug","--no-progress":True,
                                  "--output-pattern":"changed_{original}","--codec":"av1","--detection-score-threshold":"0.35"}}
                reused=worker.jasna_preview_batch(unrelated)
                self.assertEqual(reused["generated"],0);self.assertEqual(reused["paths"],first["paths"]);self.assertEqual(run.call_count,1)
                for flag,value in (("--sd15-steps","40"),("--sd15-strength","0.5"),("--sd15-freeu",False),
                                   ("--detection-model","lada-yolo-v4"),("--detection-score-threshold","0.5"),("--fp16",False)):
                    with self.subTest(flag=flag):
                        changed=worker.jasna_preview_batch({**profile,"cli":{**profile["cli"],flag:value}})
                        self.assertEqual(changed["generated"],2)
                self.assertEqual(run.call_count,7)

    def test_incomplete_variant_batch_is_not_cached_and_partial_files_are_removed(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);source=root/"image.png";Image.new("RGB",(8,8)).save(source)
            profile={"executable":sys.executable,"input":str(source),"seed":5,"cli":{"--sd15-variants":"3"},"stateDirectory":str(root/"state")}
            def incomplete(command,cwd):
                first=worker.jasna_variant_paths(Path(command[command.index("--output")+1]),3)[0]
                Image.new("RGB",(8,8)).save(first)
                return 0,"missing two variants"
            with patch.object(worker,"run_jasna_command",side_effect=incomplete),self.assertRaisesRegex(RuntimeError,"失败"):
                worker.jasna_preview_batch(profile)
            self.assertEqual(list((root/"state/image-previews").glob("*.png")),[])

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

class JasnaBatchContracts(unittest.TestCase):
    def test_folder_logs_report_current_original_before_completion(self):
        with tempfile.TemporaryDirectory() as directory:
            profile=self.profile(Path(directory),["one.png","two.png"])
            with patch.object(worker,"run_jasna_command",side_effect=self.fake([])):result=worker.jasna_batch(profile)
            self.assertTrue(all("error" not in item for item in result["items"]))
            events=[json.loads(call.args[1].removeprefix("JASNA_ITEM ")) for call in self.events.call_args_list
                    if str(call.args[1]).startswith("JASNA_ITEM ")]
            for identifier in ("job-0","job-1"):
                progress=next(index for index,item in enumerate(events) if item["id"]==identifier and item.get("progress"))
                complete=next(index for index,item in enumerate(events) if item["id"]==identifier and "result" in item)
                self.assertLess(progress,complete)
                self.assertEqual(events[progress]["progress"]["phase"],"整图处理")
                self.assertEqual(sum(item["id"]==identifier and item.get("running",False) for item in events),1)
                self.assertFalse(events[progress].get("running"),"status updates must not restart existing item timers")

    def setUp(self):
        quiet=patch.object(worker,"emit");self.events=quiet.start();self.addCleanup(quiet.stop)

    def profile(self, root, names, **extra):
        jobs = []
        for index, name in enumerate(names):
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            if path.suffix in worker.IMAGE_SUFFIXES: Image.new("RGB",(12,8),(22,44,66)).save(path)
            else: path.write_bytes(b"original-video-" + str(index).encode())
            jobs.append({"id":f"job-{index}","input":str(path)})
        return {"executable":sys.executable,"stateDirectory":str(root/"state"),"outputDirectory":str(root/"out"),
                "operation":"batch","model":"ltx","cli":{"--output-pattern":"{original}_restored.mp4"},"jobs":jobs,**extra}

    def fake(self, commands, fail=None):
        def run(command, directory, environment=None, on_line=None):
            commands.append(command)
            source=Path(command[command.index("--input")+1]);output=Path(command[command.index("--output")+1])
            inputs=sorted(source.iterdir()) if source.is_dir() else [source]
            for index, path in enumerate(inputs):
                suffix=Path(command[command.index("--output-pattern")+1]).suffix if "--output-pattern" in command else ".mp4"
                target=output/(path.stem+suffix) if source.is_dir() else output
                if on_line: on_line(f"[{index+1}/{len(inputs)}] Processing {path.name} -> {target.name}")
                if fail is not None and source.is_dir() and index == fail: return 1,"simulated item failure"
                variants=int(command[command.index("--sd15-variants")+1]) if "--sd15-variants" in command else 1
                for result in worker.jasna_variant_paths(target,variants):
                    result.parent.mkdir(parents=True,exist_ok=True)
                    if path.suffix==".png": Image.new("RGB",(12,8),(77,88,99)).save(result)
                    else: result.write_bytes(b"restored-video")
            return 0,"done"
        return run

    def scheme_profile(self, root):
        uploads=root/"state/scheme-uploads";uploads.mkdir(parents=True,exist_ok=True)
        jobs=[]
        for index,color in enumerate(((22,44,66,120),(44,55,66,255))):
            path=uploads/(str(index)+".bin")
            Image.new("RGBA",(12,8),color).save(path,"PNG")
            jobs.append({"id":"scheme-"+str(index),"input":str(path),"regions":[{"box":[2,1,7,6]}]})
        return {"executable":sys.executable,"stateDirectory":str(root/"state"),"operation":"scheme-image-batch",
                "model":"ltx","seed":111,"steps":30,"strength":.5,"cli":{"--sd15-freeu":False},"jobs":jobs}

    def test_scheme_backend_timing_and_cache_cleanup(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.scheme_profile(root);commands=[]
            original=Path(profile["jobs"][0]["input"]).read_bytes()
            with patch.object(worker,"run_jasna_command",side_effect=self.fake(commands)), patch.object(worker.time,"monotonic",side_effect=[10.0,52.75]):
                report=worker.jasna_scheme_image_batch(profile)
            self.assertEqual([item["seconds"] for item in report["items"]],[42.75,42.75])
            self.assertTrue(all(item["timingScope"]=="batch" and not item["cached"] for item in report["items"]))
            keys=[item["cacheKey"] for item in report["items"]]
            cache=root/"state/image-previews"
            self.assertTrue(all((cache/("scheme-"+key+".json")).is_file() for key in keys))
            cached_profile=self.scheme_profile(root)
            with patch.object(worker,"run_jasna_command") as process:
                cached=worker.jasna_scheme_image_batch(cached_profile)
            process.assert_not_called()
            self.assertTrue(all(item["cached"] and "seconds" not in item for item in cached["items"]),"cache lookup is never reported as fresh inference time")
            (cache/"unrelated-output.png").write_bytes(b"keep")
            value=worker.jasna_delete_scheme_cache({**profile,"cacheKeys":keys,"protectedKeys":[keys[1]]})
            self.assertEqual(value["removed"],1)
            self.assertFalse((cache/(keys[0]+".png")).exists());self.assertTrue((cache/(keys[1]+".png")).is_file())
            self.assertTrue((cache/"unrelated-output.png").is_file())
            worker.run({"profile":{**profile,"engine":"jasna","operation":"delete-scheme-cache","executable":"X:/not-installed.exe","cacheKeys":[keys[0]]}})
            self.assertEqual(self.events.call_args.args[0],"result","cache-only cleanup does not require the official executable")
            (cache/("scheme-"+keys[1]+".json")).unlink()
            legacy_image=Path(self.scheme_profile(root)["jobs"][1]["input"]).read_bytes()
            worker.jasna_delete_scheme_cache({**profile,"legacySources":[{"image":worker.base64.b64encode(legacy_image).decode(),
                "configurations":[{"options":{"steps":30,"strength":.5,"seed":111,"model":"ltx","secondary":"none","cli":{"--sd15-freeu":False}},"seed":111}]}]})
            self.assertFalse((cache/(keys[1]+".png")).exists())
            unmanaged="f"*64;(cache/(unmanaged+".png")).write_bytes(original)
            with self.assertRaisesRegex(ValueError,"只能清理方案测试"):
                worker.jasna_delete_scheme_cache({**profile,"cacheKeys":[unmanaged]})
            self.assertTrue((cache/(unmanaged+".png")).is_file(),"standalone Jasna caches and user outputs are never deleted")
            with self.assertRaisesRegex(ValueError,"标识无效"):
                worker.jasna_delete_scheme_cache({**profile,"cacheKeys":["../../original"]})

    def test_scheme_queue_batches_images_without_cutting_native_outputs(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.scheme_profile(root)
            # Test-page masks do not change the native Jasna result or its cache.
            profile["jobs"].append({**profile["jobs"][0],"id":"same-pixels","regions":[{"box":[7,2,10,7]}]})
            originals={job["id"]:np.asarray(Image.open(job["input"]).convert("RGBA")) for job in profile["jobs"]}
            commands=[]
            with patch.object(worker,"run_jasna_command",side_effect=self.fake(commands)):
                result=worker.jasna_scheme_image_batch(profile)
            self.assertEqual(len(commands),1)
            self.assertEqual(len(list((root/"state/image-previews").glob("*.png"))),2)
            self.assertEqual(list((root/"state/scheme-uploads").iterdir()),[])
            self.assertEqual(len(result["items"]),3)
            events=[json.loads(call.args[1].removeprefix("JASNA_SCHEME_ITEM ")) for call in self.events.call_args_list if str(call.args[1]).startswith("JASNA_SCHEME_ITEM ")]
            returned={event["id"]:event["result"] for event in events if "result" in event}
            for job in profile["jobs"]:
                pixels=np.asarray(Image.open(io.BytesIO(worker.base64.b64decode(returned[job["id"]]["image"]))))
                original=originals[job["id"]]
                np.testing.assert_array_equal(pixels[:,:,3],original[:,:,3])
                np.testing.assert_array_equal(pixels[:,:,:3],np.broadcast_to([77,88,99],pixels[:,:,:3].shape))
            profile=self.scheme_profile(root)
            with patch.object(worker,"run_jasna_command") as process: cached=worker.jasna_scheme_image_batch(profile)
            process.assert_not_called();self.assertTrue(all("error" not in item for item in cached["items"]))

    def test_text_background_batch_requires_successful_repair_in_every_selected_box(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            profile = self.scheme_profile(root)
            profile.update(detectionMode="mask-repair", textBackground=True)
            unchanged = root / "state/scheme-uploads/unchanged.bin"
            Image.new("RGBA", (12, 8), (55, 66, 77, 255)).save(unchanged, "PNG")
            profile["jobs"].append({"id": "unchanged", "input": str(unchanged), "regions": [{"box": [2, 1, 7, 6]}]})
            originals = {job["id"]: np.array(Image.open(job["input"]).convert("RGBA")) for job in profile["jobs"]}

            def batch(value, *, on_item):
                self.assertEqual(len(value["jobs"]), 3)
                for job in value["jobs"]:
                    output = Path(job["outputDirectory"]) / (job["id"] + ".png")
                    output.parent.mkdir(parents=True, exist_ok=True)
                    color = (55, 66, 77) if job["id"] == "unchanged" else (77, 88, 99)
                    Image.new("RGB", (12, 8), color).save(output)
                    on_item({"id": job["id"], "result": {"path": str(output),
                        "detection": {"boxes": job["imageRegions"], "matchedTargets": int(job["id"] != "scheme-1")}}})

            with patch.object(worker, "jasna_batch", side_effect=batch) as native:
                report = worker.jasna_scheme_image_batch(profile)
            native.assert_called_once()
            first, missing, unchanged = report["items"]
            self.assertNotIn("error", first)
            self.assertIn("未命中全部", missing["error"])
            self.assertIn("未修复第 1 个文字框", unchanged["error"])
            event = next(json.loads(call.args[1].split(" ", 1)[1]) for call in self.events.call_args_list
                         if "JASNA_SCHEME_ITEM " in call.args[1] and first["id"] in call.args[1])
            pixels = np.asarray(Image.open(io.BytesIO(worker.base64.b64decode(event["result"]["image"]))))
            expected = originals[first["id"]]
            expected[1:6, 2:7, :3] = (77, 88, 99)
            np.testing.assert_array_equal(pixels, expected)

    def test_discard_scheme_uploads_removes_only_the_matching_batch(self):
        with tempfile.TemporaryDirectory() as directory:
            state = Path(directory) / "state"
            uploads = state / "scheme-uploads"; uploads.mkdir(parents=True)
            identifier = "0f3f340a-28d2-497d-ad48-1551904d47ac"
            owned = uploads / (identifier + "-" + "a" * 64 + ".bin")
            others = [uploads / ("b" * 64 + ".bin"), uploads / (identifier + "-other.bin")]
            for path in [owned, *others]:
                path.write_bytes(b"image")
            self.assertEqual(worker.jasna_discard_scheme_uploads({"stateDirectory": str(state), "uploadId": identifier}), {"removed": 1})
            self.assertFalse(owned.exists())
            self.assertTrue(all(path.is_file() for path in others))

    def test_scheme_queue_accepts_images_without_manual_masks(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.scheme_profile(root)
            for job in profile["jobs"]: job["regions"]=[]
            commands=[]
            with patch.object(worker,"run_jasna_command",side_effect=self.fake(commands)):
                value=worker.jasna_scheme_image_batch(profile)
            self.assertEqual(len(commands),1);self.assertTrue(all("error" not in item for item in value["items"]))
            events=[json.loads(call.args[1].removeprefix("JASNA_SCHEME_ITEM ")) for call in self.events.call_args_list if str(call.args[1]).startswith("JASNA_SCHEME_ITEM ")]
            results=[event["result"] for event in events if "result" in event]
            self.assertEqual(len(results),2)
            for result,alpha in zip(results,(120,255)):
                pixels=np.asarray(Image.open(io.BytesIO(worker.base64.b64decode(result["image"]))))
                np.testing.assert_array_equal(pixels[:,:,:3],np.broadcast_to([77,88,99],pixels[:,:,:3].shape))
                self.assertTrue((pixels[:,:,3]==alpha).all())

    def test_scheme_batch_reuses_single_image_cache_and_reports_bad_items(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.scheme_profile(root);commands=[]
            first=profile["jobs"][0]
            data={"image":worker.base64.b64encode(Path(first["input"]).read_bytes()).decode(),"regions":first["regions"],"profile":profile}
            with patch.object(worker,"run_jasna_command",side_effect=self.fake(commands)):
                worker.jasna_scheme_image(data)
                bad=root/"state/scheme-uploads/bad.bin";bad.write_bytes(b"broken image")
                profile["jobs"].append({"id":"bad","input":str(bad),"regions":first["regions"]})
                outside=root/"original.png";outside.write_bytes(Path(first["input"]).read_bytes())
                profile["jobs"].append({"id":"outside","input":str(outside),"regions":first["regions"]})
                result=worker.jasna_scheme_image_batch(profile)
                self.assertTrue(outside.is_file(),"batch staging cleanup never deletes an original outside the upload directory")
            self.assertEqual(len(commands),2) # Single-image cache is reused; only the second image starts a process.
            self.assertIn("error",result["items"][-1]);self.assertTrue(all("error" not in item for item in result["items"][:2]))
            self.assertEqual(list((root/"state/scheme-uploads").iterdir()),[])

    def test_scheme_batch_failed_outputs_do_not_poison_preview_cache(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.scheme_profile(root);commands=[]
            with patch.object(worker,"run_jasna_command",side_effect=self.fake(commands,fail=0)):
                failed=worker.jasna_scheme_image_batch(profile)
            self.assertIn("error",failed["items"][0]);self.assertNotIn("error",failed["items"][1])
            self.assertEqual(len(list((root/"state/image-previews").glob("*.png"))),1)
            profile=self.scheme_profile(root)
            with patch.object(worker,"run_jasna_command",side_effect=self.fake(commands)):
                retried=worker.jasna_scheme_image_batch(profile)
            self.assertTrue(all("error" not in item for item in retried["items"]))
            self.assertEqual(len(list((root/"state/image-previews").glob("*.png"))),2)
            profile=self.scheme_profile(root);profile["jobs"]=profile["jobs"][:1];profile["seed"]=222
            def malformed(command, directory, **kwargs):
                output=Path(command[command.index("--output")+1]);output.parent.mkdir(parents=True,exist_ok=True)
                output.write_bytes(b"broken generated PNG");return 0,"done"
            with patch.object(worker,"run_jasna_command",side_effect=malformed):
                broken=worker.jasna_scheme_image_batch(profile)
            self.assertIn("error",broken["items"][0])
            self.assertEqual(len(list((root/"state/image-previews").glob("*.png"))),2,"invalid PNG never becomes a preview cache entry")

    def test_mixed_batch_reuses_two_processes_and_maps_collisions_and_variants(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            profile=self.profile(root,["a/same.jpg","b/same.png","one.mp4","two.mp4"],
                cli={"--output-pattern":"{original}_restored.mp4","--sd15-variants":"2","--ltx-seed":"99"})
            originals={job["input"]:Path(job["input"]).read_bytes() for job in profile["jobs"]}
            commands=[]
            with patch.object(worker,"run_jasna_command",side_effect=self.fake(commands)), contextlib.redirect_stdout(io.StringIO()):
                result=worker.jasna_batch(profile)
            self.assertEqual(len(commands),2)
            self.assertTrue(all(Path(command[command.index("--input")+1]).name=="input" for command in commands))
            image_args=commands[0];video_args=commands[1]
            self.assertIn("--sd15-variants",image_args);self.assertNotIn("--ltx-seed",image_args)
            self.assertIn("--ltx-seed",video_args);self.assertNotIn("--sd15-variants",video_args)
            self.assertEqual(len(result["items"]),4)
            self.assertEqual([Path(item["path"]).name for item in result["items"][:2]],["same_restored_v1.png","same_restored_1_v1.png"])
            self.assertTrue(all(Path(path).is_file() for item in result["items"] for path in item["paths"]))
            self.assertEqual(originals,{name:Path(name).read_bytes() for name in originals})
            self.assertEqual(list((root/"state/batches").iterdir()),[])

    def test_failed_image_keeps_completed_items_and_continues_untouched_items(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.profile(root,["one.png","bad.png","three.png"])
            commands=[]
            with patch.object(worker,"run_jasna_command",side_effect=self.fake(commands,fail=1)), contextlib.redirect_stdout(io.StringIO()):
                result=worker.jasna_batch(profile)
            self.assertEqual(len(commands),2)
            self.assertTrue(Path(result["items"][0]["path"]).is_file())
            self.assertIn("error",result["items"][1])
            self.assertTrue(Path(result["items"][2]["path"]).is_file())
            self.assertEqual(list((root/"state/batches").iterdir()),[],"failed image runs do not keep staged copies of originals")
            failed=profile["jobs"][1]
            retry={**profile,**failed,"jobId":failed["id"],"operation":"process"}
            commands=[]
            with patch.object(worker,"run_jasna_command",side_effect=self.fake(commands)), contextlib.redirect_stdout(io.StringIO()):
                value=worker.process_jasna(retry)
            self.assertTrue(Path(value["path"]).is_file())
            self.assertEqual(list((root/"state/batches").iterdir()),[])

    def test_interrupted_images_discard_staging_and_retry_as_one_batch(self):
        for failure in [(1,"interrupted before first image"),RuntimeError("process interrupted")]:
            with self.subTest(failure=str(failure)),tempfile.TemporaryDirectory() as directory:
                root=Path(directory);profile=self.profile(root,["one.png","two.png"])
                originals={job["input"]:Path(job["input"]).read_bytes() for job in profile["jobs"]}
                with patch.object(worker,"run_jasna_command",**({"side_effect":failure} if isinstance(failure,Exception) else {"return_value":failure})):
                    if isinstance(failure,Exception):
                        with self.assertRaisesRegex(RuntimeError,"process interrupted"):worker.jasna_batch(profile)
                    else:worker.jasna_batch(profile)
                self.assertEqual(list((root/"state/batches").iterdir()),[])
                commands=[]
                with patch.object(worker,"run_jasna_command",side_effect=self.fake(commands)):
                    result=worker.jasna_batch(profile)
                self.assertEqual(len(commands),1)
                self.assertTrue(all("error" not in item for item in result["items"]))
                self.assertEqual(originals,{name:Path(name).read_bytes() for name in originals})

    def test_ltx_retry_uses_original_batch_paths_and_checkpoint_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.profile(root,["one.mp4","two.mp4"])
            commands=[]
            with patch.object(worker,"run_jasna_command",side_effect=self.fake(commands,fail=0)), contextlib.redirect_stdout(io.StringIO()):
                result=worker.jasna_batch(profile)
            self.assertIn("error",result["items"][0])
            retry={**profile,**profile["jobs"][0],"jobId":"job-0","operation":"process"}
            plan=worker.jasna_plan(retry)
            self.assertTrue(plan["resume"])
            batch=plan["batch"]
            commands=[]
            with patch.object(worker,"run_jasna_command",side_effect=self.fake(commands)), contextlib.redirect_stdout(io.StringIO()):
                value=worker.process_jasna(retry)
            command=commands[0]
            self.assertEqual(command[command.index("--input")+1],batch["input"])
            self.assertEqual(command[command.index("--output")+1],batch["output"])
            self.assertEqual(command[command.index("--working-directory")+1],plan["work"])
            self.assertTrue(Path(value["path"]).is_file())
            self.assertEqual(list((root/"state/batches").iterdir()),[])

    def test_startup_failure_does_not_restart_for_each_item(self):
        with tempfile.TemporaryDirectory() as directory:
            profile=self.profile(Path(directory),["a.png","b.png","c.png"])
            with patch.object(worker,"run_jasna_command",return_value=(1,"installation failed")) as run, contextlib.redirect_stdout(io.StringIO()):
                result=worker.jasna_batch(profile)
            self.assertEqual(run.call_count,1)
            self.assertTrue(all("启动失败" in item["error"] for item in result["items"]))


    def test_cross_volume_copy_and_custom_work_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            profile=self.profile(root,["one.mp4","two.mp4"],cli={"--working-directory":str(root/"custom")})
            commands=[]
            with patch.object(worker.os,"link",side_effect=OSError("cross volume")), patch.object(worker,"run_jasna_command",side_effect=self.fake(commands)):
                result=worker.jasna_batch(profile)
            self.assertEqual(len(commands),1)
            self.assertTrue(all("error" not in item for item in result["items"]))
            command=commands[0]
            self.assertTrue(Path(command[command.index("--working-directory")+1]).is_relative_to(root/"custom"))

    def test_segment_jobs_keep_individual_resume_behavior(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.profile(root,["one.mp4","two.mp4"],cli={"--segments":"1-2"})
            commands=[]
            with patch.object(worker,"run_jasna_command",side_effect=self.fake(commands)):
                result=worker.jasna_batch(profile)
            self.assertEqual(len(commands),2)
            self.assertTrue(all("--segments" in command for command in commands))
            self.assertTrue(all("error" not in item for item in result["items"]))

    def test_process_reader_delivers_complete_utf8_lines(self):
        received=[]
        code,logs=worker.run_jasna_command([sys.executable,"-u","-c",
            "import sys,time; data='[1/2] Processing 测试.png -> x.png\\nnext\\rfinal'.encode('utf-8'); "
            "[(sys.stdout.buffer.write(bytes([byte])),sys.stdout.flush(),time.sleep(.001)) for byte in data]"],
            Path(sys.executable).parent,on_line=received.append)
        self.assertEqual(code,0)
        self.assertEqual(received,["[1/2] Processing 测试.png -> x.png","next","final"])
        self.assertIn("测试.png",logs)

    def test_interrupted_batch_retries_in_one_process_with_same_paths(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.profile(root,["one.mp4","two.mp4"])
            with patch.object(worker,"run_jasna_command",return_value=(1,"interrupted before first item")):
                worker.jasna_batch(profile)
            first=worker.jasna_plan({**profile,**profile["jobs"][0],"jobId":"job-0"})
            commands=[]
            with patch.object(worker,"run_jasna_command",side_effect=self.fake(commands)):
                result=worker.jasna_batch(profile)
            self.assertEqual(len(commands),1)
            command=commands[0]
            self.assertEqual(command[command.index("--input")+1],str(Path(first["batch"]["input"]).parent))
            self.assertEqual(command[command.index("--working-directory")+1],first["work"])
            self.assertTrue(all("error" not in item for item in result["items"]))

    def test_preexisting_single_file_checkpoints_are_not_relocated(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.profile(root,["one.mp4","two.mp4"])
            plans=[]
            for job in profile["jobs"]:
                plan=worker.jasna_plan({**profile,**job,"jobId":job["id"]})
                worker.jasna_write_manifest(plan,"running");plans.append(plan)
            commands=[]
            with patch.object(worker,"run_jasna_command",side_effect=self.fake(commands)):
                result=worker.jasna_batch(profile)
            self.assertEqual(len(commands),2)
            for command,plan,job in zip(commands,plans,profile["jobs"]):
                self.assertEqual(command[command.index("--input")+1],job["input"])
                self.assertEqual(command[command.index("--working-directory")+1],plan["work"])
            self.assertTrue(all("error" not in item for item in result["items"]))

    def test_folder_entry_batches_recursively_and_keeps_relative_output_directories(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            profile=self.profile(root,["inputs/a.png","inputs/nested/b.png","inputs/movie.mp4"])
            profile.update(input=str(root/"inputs"),operation="process",promptId="folder-job")
            commands=[]
            with patch.object(worker,"run_jasna_command",side_effect=self.fake(commands)):
                result=worker.process_jasna(profile)
            self.assertEqual(len(commands),2)
            self.assertEqual(len(result["paths"]),3)
            output=root/"out/inputs_restored"
            self.assertEqual(Path(result["path"]),output)
            self.assertTrue((output/"a_restored.png").is_file())
            self.assertTrue((output/"nested/b_restored.png").is_file())
            self.assertFalse(any(call.args[1].startswith("JASNA_ITEM ") for call in self.events.call_args_list))


class JasnaGridContracts(unittest.TestCase):
    def setUp(self):
        quiet=patch.object(worker,"emit");quiet.start();self.addCleanup(quiet.stop)

    def test_grid_rejects_flat_and_transparent_pixels_but_finds_periodic_edges(self):
        yy,xx=np.indices((96,96));pixels=np.zeros((96,96,4),np.uint8);pixels[:,:,3]=255
        pixels[:,:,:3]=np.stack([((xx//8+yy//8)%2)*180+30,((xx//8)%2)*150+50,((yy//8)%2)*150+50],axis=2)
        self.assertTrue(worker.jasna_grid_candidates(Image.fromarray(pixels,"RGBA")))
        pixels[:,:,3]=0
        self.assertEqual(worker.jasna_grid_candidates(Image.fromarray(pixels,"RGBA")),[])
        self.assertEqual(worker.jasna_grid_candidates(Image.new("RGB",(160,120),(100,110,120))),[])

    def fixture(self, root, count=2):
        source=root/"source.png";Image.new("RGBA",(640,480),(20,40,60,120)).save(source)
        boxes=[[300,120,421,195],[450,120,490,160],[100,300,220,375]]
        profile={"input":str(source),"stateDirectory":str(root/"state"),"imageRegions":boxes,
                 "preprocess":{"mode":"regions","minimumSize":512,"padding":96,"feather":32,"smallRegionRetry":True,"gridRetry":True},
                 "cli":{"--detection-model":"rfdetr-v6-large","--detection-score-threshold":"0.4","--detection-model-path":"custom-large.onnx"}}
        return {"id":"one","input":str(source),"output":str(root/"out.png"),"count":count,"profile":profile}

    def test_grid_uses_candidates_after_small_stage_and_preserves_pixels_per_variant(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);entry=self.fixture(root);calls=[];baselines=[];complete=[];progress=[]
            proposal=[296,104,424,216]
            def native(entries,**kwargs):
                calls.append(entries);current=entries[0];paths=worker.jasna_variant_paths(Path(current["output"]),2)
                for variant,path in enumerate(paths):
                    path.parent.mkdir(parents=True,exist_ok=True)
                    with Image.open(entry["input"]) as source:picture=source.copy()
                    if len(calls)==1:
                        picture.paste((90,70,60,120),(450,120,490,160));picture.putpixel((310,130),(21,40,60,120))
                        picture.putpixel((5,5),(99,40,60,120))
                        if variant==1:picture.paste((90,70,60,120),(300,120,421,195))
                        baselines.append(np.asarray(picture).copy())
                    else:picture.paste((180,100,80,255),(0,0,640,480))
                    picture.save(path)
                if kwargs.get("on_progress"):kwargs["on_progress"]("one","sample",part=1,parts=1)
                result={"path":str(paths[0]),"paths":[str(path) for path in paths],"log":"mock"}
                kwargs["on_item"]("one",result);return {"one":result}
            with patch.object(worker,"jasna_preprocess_batch_once",side_effect=native),patch.object(worker,"jasna_grid_candidates",return_value=[proposal,[10,10,42,42]]):
                result=worker.jasna_preprocess_batch([entry],on_item=lambda *args:complete.append(args),on_progress=lambda *args,**values:progress.append(values))["one"]
            self.assertNotIn("error",result);self.assertEqual(len(calls),2);self.assertEqual(len(complete),1)
            self.assertFalse(calls[0][0]["profile"]["preprocess"]["gridRetry"])
            self.assertTrue(calls[0][0]["profile"]["preprocess"]["smallRegionRetry"])
            retry=calls[1][0]["profile"]
            self.assertEqual(retry["imageRegions"],[proposal]);self.assertEqual(retry["preprocess"]["minimumSize"],256)
            self.assertEqual(retry["preprocess"]["padding"],96);self.assertFalse(retry["preprocess"]["gridRetry"])
            self.assertFalse(retry["preprocess"]["smallRegionRetry"]);self.assertEqual(retry["cli"]["--detection-model"],"rfdetr-v6")
            self.assertEqual(retry["cli"]["--detection-score-threshold"],"0.25");self.assertNotIn("--detection-model-path",retry["cli"])
            self.assertEqual(result["repair"]["attempts"][-1]["regionIndices"],[0]);self.assertEqual(progress[-1]["phase"],"网格v6补检")
            for index,path in enumerate(result["paths"]):
                after=np.array(Image.open(path));before=baselines[index];changed=np.any(before[:,:,:3]!=[20,40,60],axis=2)
                np.testing.assert_array_equal(after[changed],before[changed])
                np.testing.assert_array_equal(after[300:375,100:220],before[300:375,100:220])
                self.assertTrue(np.all(after[:,:,3]==120));self.assertEqual(tuple(after[0,0]),(20,40,60,120))
                if index==0:self.assertEqual(tuple(after[150,350]),(180,100,80,120))

    def test_no_candidate_or_no_known_region_never_forces_a_crop(self):
        for known in (True,False):
            with self.subTest(known=known),tempfile.TemporaryDirectory() as directory:
                entry=self.fixture(Path(directory),1);entry["profile"]["preprocess"]["smallRegionRetry"]=False
                if not known:entry["profile"]["imageRegions"]=[]
                def native(entries,**kwargs):
                    Path(entry["output"]).write_bytes(Path(entry["input"]).read_bytes())
                    result={"path":entry["output"],"paths":[entry["output"]],"log":"base"}
                    kwargs["on_item"]("one",result);return {"one":result}
                with patch.object(worker,"jasna_preprocess_batch_once",side_effect=native) as run:
                    result=worker.jasna_preprocess_batch([entry])["one"]
                self.assertNotIn("error",result);self.assertEqual(run.call_count,1)
                self.assertTrue(result.get("unchanged",True));self.assertNotIn("attempts",result.get("repair",{}))

    def test_failed_grid_confirmation_keeps_baseline_and_reports_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            entry=self.fixture(Path(directory),1);entry["profile"]["preprocess"]["smallRegionRetry"]=False;calls=[];complete=[]
            def native(entries,**kwargs):
                calls.append(entries)
                if len(calls)==1:
                    Path(entry["output"]).write_bytes(Path(entry["input"]).read_bytes())
                    result={"path":entry["output"],"paths":[entry["output"]],"log":"base"}
                else:result={"error":"v6 failure"}
                kwargs["on_item"]("one",result);return {"one":result}
            with patch.object(worker,"jasna_preprocess_batch_once",side_effect=native),patch.object(worker,"jasna_grid_candidates",return_value=[[296,104,424,216]]):
                result=worker.jasna_preprocess_batch([entry],on_item=lambda *args:complete.append(args))["one"]
            self.assertIn("保留此前结果",result["error"]);self.assertEqual(len(complete),1)
            self.assertEqual(Path(result["path"]).read_bytes(),Path(entry["input"]).read_bytes())
            self.assertEqual(result["repair"]["attempts"][-1]["kind"],"grid-v6")

    def test_grid_identity_is_opt_in_and_validates_boolean(self):
        with tempfile.TemporaryDirectory() as directory:
            profile=self.fixture(Path(directory))["profile"]
            enabled=worker.jasna_preprocess_identity(profile)
            disabled=worker.jasna_preprocess_identity({**profile,"preprocess":{**profile["preprocess"],"gridRetry":False}})
            self.assertEqual(enabled["version"],4);self.assertNotEqual(enabled,disabled)
            with self.assertRaisesRegex(ValueError,"布尔"):
                worker.jasna_preprocess_settings({**profile,"preprocess":{**profile["preprocess"],"gridRetry":"true"}})


class JasnaPreprocessContracts(unittest.TestCase):
    def fixed_context_profile(self,root,mode,expansion=0):
        root.mkdir(parents=True,exist_ok=True);profile=self.profile(root,mode)
        yy,xx=np.indices((480,640));rgba=np.stack(((xx*3)%200+20,(yy*5)%200+20,((xx+yy)*7)%200+20,np.full_like(xx,120)),axis=2).astype(np.uint8)
        rgba[125,125,3]=0;Image.fromarray(rgba,"RGBA").save(profile["input"])
        profile.update(operation="batch",imageRegions=[[120,120,160,160],[170,120,210,160]])
        profile["preprocess"].update(context="grid",mosaicBlockSize=8,mosaicRetryExpansion=expansion,feather=16)
        profile["jobs"]=[{"id":"one","input":profile["input"]}]
        return profile

    def test_fixed_grid_context_uses_original_candidates_and_restores_unprocessed_inputs(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);staged=[];plans=[];scanned=[]
            def scanner(image):scanned.append(np.asarray(image).copy());return [[112,112,168,168],[176,112,224,168]]
            def untouched(command,cwd,**kwargs):
                inputs=Path(command[command.index("--input")+1]);outputs=Path(command[command.index("--output")+1]);current=[]
                for path in sorted(inputs.iterdir()):
                    with Image.open(path) as picture:
                        current.append(np.asarray(picture).copy())
                        for target in worker.jasna_variant_paths(outputs/path.name,2):picture.save(target)
                staged.append(current);return 0,"No mosaics detected"
            for mode in ("regions","remosaic"):
                profile=self.fixed_context_profile(root/mode,mode)
                before=Path(profile["input"]).read_bytes()
                with patch.object(worker,"jasna_grid_candidates",side_effect=scanner),patch.object(worker,"run_jasna_command",side_effect=untouched):
                    result=worker.jasna_batch(profile)["items"][0]
                self.assertNotIn("error",result);self.assertTrue(result["unchanged"]);plans.append(result["contextCrops"])
                for path in result["paths"]:
                    with Image.open(path) as final,Image.open(profile["input"]) as source:np.testing.assert_array_equal(np.asarray(final),np.asarray(source))
                self.assertEqual(Path(profile["input"]).read_bytes(),before)
            self.assertEqual(plans[0],plans[1]);self.assertEqual([p["rectangle"] for p in plans[0]],[[12,12,268,268],[72,12,328,268]])
            np.testing.assert_array_equal(scanned[0],scanned[1])
            for index,rect in enumerate(plans[0]):
                l,t,r,b=rect["rectangle"];allowed=np.zeros(staged[0][index].shape[:2],bool)
                for x1,y1,x2,y2 in [[120,120,160,160],[170,120,210,160]]:allowed[max(0,y1-t):min(b-t,y2-t),max(0,x1-l):min(r-l,x2-l)]=True
                np.testing.assert_array_equal(staged[0][index][~allowed],staged[1][index][~allowed])
                self.assertTrue(np.any(staged[0][index][allowed,:3]!=staged[1][index][allowed,:3]))

    def test_weak_remosaic_retry_keeps_windows_prior_pixels_and_other_regions(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.fixed_context_profile(root,"remosaic",16);calls=[];scans=[];inputs_seen=[]
            original=np.asarray(Image.open(profile["input"])).copy()
            rectangles=[(12,12,268,268),(72,12,328,268)]
            def scanner(image):scans.append(1);return [[112,112,168,168],[176,112,224,168]]
            def official(command,cwd,**kwargs):
                calls.append(command);inputs=Path(command[command.index("--input")+1]);outputs=Path(command[command.index("--output")+1]);files=sorted(inputs.iterdir())
                self.assertEqual(len(files),2 if len(calls)==1 else 1)
                current=[]
                for part,path in enumerate(files):
                    with Image.open(path) as staged:current.append(np.asarray(staged).copy())
                    rect=rectangles[part] if len(calls)==1 else rectangles[0];l,t,r,b=rect
                    for variant,target in enumerate(worker.jasna_variant_paths(outputs/path.name,2)):
                        picture=Image.fromarray(original[t:b,l:r].copy(),"RGBA")
                        if len(calls)==1:
                            if part==0:
                                pixel=original[124,124].copy();pixel[0]+=1;picture.putpixel((124-l,124-t),tuple(pixel))
                                if variant==1:picture.paste((201,202,203,120),(120-l,120-t,128-l,128-t))
                            else:picture.paste((101,102,103,120),(176-l,126-t,184-l,134-t))
                        else:picture.paste((230,140,90,255),(0,0,r-l,b-t))
                        picture.save(target)
                inputs_seen.append(current);return 0,"official"
            with patch.object(worker,"jasna_grid_candidates",side_effect=scanner),patch.object(worker,"run_jasna_command",side_effect=official):
                result=worker.jasna_batch(profile)["items"][0]
            self.assertNotIn("error",result);self.assertEqual(len(calls),2);self.assertEqual(len(scans),1)
            self.assertEqual(inputs_seen[0][0].shape,inputs_seen[1][0].shape)
            attempt=result["repair"]["attempts"][0];self.assertEqual(attempt["regionIndices"],[0]);self.assertEqual(attempt["contextCrops"],[result["contextCrops"][0]])
            baseline=result["repair"]["remosaicBaseline"]["variants"][0]["regions"][0]
            self.assertGreater(baseline["meanAbs"],0);self.assertEqual(baseline["changedFrac"],0)
            for variant,path in enumerate(result["paths"]):
                after=np.asarray(Image.open(path));self.assertTrue(np.all(after[:,:,3]==original[:,:,3]))
                self.assertEqual(tuple(after[130,180,:3]),(101,102,103))
                if variant==0:
                    self.assertEqual(int(after[124,124,0]),int(original[124,124,0])+1)
                    self.assertEqual(tuple(after[140,140,:3]),(230,140,90))
                else:np.testing.assert_array_equal(after[140,140],original[140,140])
                np.testing.assert_array_equal(after[125,125],original[125,125])

    def test_no_grid_candidate_does_not_start_remosaic_or_force_a_crop(self):
        with tempfile.TemporaryDirectory() as directory:
            profile=self.fixed_context_profile(Path(directory),"remosaic",16)
            with patch.object(worker,"jasna_grid_candidates",return_value=[]),patch.object(worker,"run_jasna_command") as native:
                result=worker.jasna_batch(profile)["items"][0]
            native.assert_not_called();self.assertNotIn("error",result);self.assertTrue(result["unchanged"])
            self.assertEqual(result["contextCrops"],[]);self.assertNotIn("attempts",result["repair"])

    def known_fallback_profile(self,root,expansion=0):
        profile=self.fixed_context_profile(root,"regions",0)
        profile["preprocess"].update(context="regions",padding=96,minimumSize=256,remosaicFallback=True,fallbackExpansion=expansion)
        return profile

    def test_known_fallback_checks_no_grid_regions_and_preserves_each_variant(self):
        for expansion in (0,16):
            with self.subTest(expansion=expansion),tempfile.TemporaryDirectory() as directory:
                profile=self.known_fallback_profile(Path(directory),expansion);original=np.asarray(Image.open(profile["input"])).copy()
                rects=[(12,12,268,268),(62,12,318,268)];calls=[];staged=[];completed=[]
                def official(command,cwd,**kwargs):
                    calls.append(command);inputs=Path(command[command.index("--input")+1]);outputs=Path(command[command.index("--output")+1]);files=sorted(inputs.iterdir());self.assertEqual(len(files),2 if len(calls)==1 else 1)
                    for part,path in enumerate(files):
                        rect=rects[part] if len(calls)==1 else rects[0];l,t,r,b=rect
                        with Image.open(path) as image:staged.append(np.asarray(image).copy())
                        if len(calls)==1:np.testing.assert_array_equal(staged[-1],original[t:b,l:r])
                        for variant,target in enumerate(worker.jasna_variant_paths(outputs/path.name,2)):
                            picture=Image.fromarray(original[t:b,l:r].copy(),"RGBA")
                            if len(calls)==1:
                                if part==0:
                                    pixel=original[124,124].copy();pixel[0]+=1;picture.putpixel((124-l,124-t),tuple(pixel))
                                    if variant==1:picture.paste((201,202,203,120),(120-l,120-t,128-l,128-t))
                                else:picture.paste((101,102,103,120),(176-l,126-t,184-l,134-t))
                            else:picture.paste((230,140,90,255),(0,0,r-l,b-t))
                            picture.save(target)
                    return 0,"official"
                with patch.object(worker,"jasna_grid_candidates",side_effect=AssertionError("Known masks must not be gated by grid")) as grid,patch.object(worker,"run_jasna_command",side_effect=official):
                    result=worker.jasna_batch(profile,on_item=lambda event:completed.append(event) if event.get("result") else None)["items"][0]
                grid.assert_not_called();self.assertNotIn("error",result);self.assertEqual(len(calls),2);self.assertEqual(len(completed),1)
                attempt=result["repair"]["attempts"][0];self.assertEqual(attempt["kind"],"region-remosaic");self.assertEqual(attempt["regionIndices"],[0]);self.assertEqual(attempt["expansion"],expansion)
                self.assertEqual(attempt["contextCrops"],[result["contextCrops"][0]])
                baseline=result["repair"]["fallbackBaseline"]["variants"][0]["regions"][0]
                self.assertGreater(baseline["meanAbs"],0);self.assertEqual(baseline["changedFrac"],0)
                self.assertEqual(staged[0].shape,staged[-1].shape);self.assertTrue(np.any(staged[-1]!=original[12:268,12:268]))
                for variant,path in enumerate(result["paths"]):
                    after=np.asarray(Image.open(path));np.testing.assert_array_equal(after[:,:,3],original[:,:,3]);np.testing.assert_array_equal(after[125,125],original[125,125])
                    expected=original[120:160,170:210].copy();expected[6:14,6:14]=[101,102,103,120]
                    np.testing.assert_array_equal(after[120:160,170:210],expected)
                    if variant==0:
                        self.assertEqual(int(after[124,124,0]),int(original[124,124,0])+1);self.assertEqual(tuple(after[140,140,:3]),(230,140,90))
                    else:np.testing.assert_array_equal(after[140,140],original[140,140])

    def test_known_fallback_skips_strong_results_and_keeps_raw_results_on_failure(self):
        for fail in (False,True):
            with self.subTest(fail=fail),tempfile.TemporaryDirectory() as directory:
                profile=self.known_fallback_profile(Path(directory));original=np.asarray(Image.open(profile["input"])).copy();calls=[]
                def official(command,cwd,**kwargs):
                    calls.append(command)
                    if len(calls)>1:return 1,"fallback failed"
                    inputs=Path(command[command.index("--input")+1]);outputs=Path(command[command.index("--output")+1])
                    for part,path in enumerate(sorted(inputs.iterdir())):
                        l=12 if part==0 else 62
                        with Image.open(path) as image:
                            for target in worker.jasna_variant_paths(outputs/path.name,2):
                                picture=image.copy()
                                if not fail:
                                    x=120 if part==0 else 176;y=120 if part==0 else 126;picture.paste((201,202,203,120),(x-l,y-12,x-l+8,y-12+8))
                                picture.save(target)
                    return 0,"raw"
                with patch.object(worker,"run_jasna_command",side_effect=official),patch.object(worker,"jasna_grid_candidates",side_effect=AssertionError("no grid gate")):
                    result=worker.jasna_batch(profile)["items"][0]
                self.assertEqual(len(calls),2 if fail else 1);self.assertEqual("error" in result,fail)
                if fail:
                    for path in result["paths"]:np.testing.assert_array_equal(np.asarray(Image.open(path)),original)
                    self.assertEqual(result["repair"]["attempts"][0]["kind"],"region-remosaic")

    def test_known_fallback_reuses_immutable_first_pass_without_reloading_it(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.known_fallback_profile(root);calls=[]
            original=np.asarray(Image.open(profile["input"])).copy()
            def official(command,cwd,**kwargs):
                calls.append(command);inputs=Path(command[command.index("--input")+1]);outputs=Path(command[command.index("--output")+1])
                for path in inputs.iterdir():
                    with Image.open(path) as image:
                        for target in worker.jasna_variant_paths(outputs/path.name,2):image.save(target)
                return 0,"unchanged"
            with patch.object(worker,"run_jasna_command",side_effect=official):first=worker.jasna_batch(profile)["items"][0]
            self.assertEqual(len(calls),2);saved=first["regionBaseline"];snapshots=[Path(path).read_bytes() for path in saved["paths"]]
            other={**profile,"stateDirectory":str(root/"other-state"),"outputDirectory":str(root/"other-results"),"baseline":saved}
            with patch.object(worker,"run_jasna_command",side_effect=official):second=worker.jasna_batch(other)["items"][0]
            self.assertNotIn("error",second);self.assertTrue(second["regionBaselineReused"]);self.assertEqual(len(calls),3)
            self.assertEqual([Path(path).read_bytes() for path in saved["paths"]],snapshots)
            for path in second["paths"]:np.testing.assert_array_equal(np.asarray(Image.open(path)),original)
            missing={**other,"stateDirectory":str(root/"missing-state"),"baseline":{**saved,"paths":[str(root/"absent.png")]*2}}
            with patch.object(worker,"run_jasna_command") as run:result=worker.jasna_batch(missing)["items"][0]
            run.assert_not_called();self.assertIn("首轮结果缺失",result["error"])

    def test_known_fallback_identity_and_conflicting_modes(self):
        with tempfile.TemporaryDirectory() as directory:
            profile=self.known_fallback_profile(Path(directory));identity=worker.jasna_preprocess_identity(profile)
            self.assertEqual(identity["version"],6);self.assertEqual(identity["fallbackExpansion"],0)
            raw={**profile,"preprocess":{**profile["preprocess"],"remosaicFallback":False}}
            self.assertEqual(worker.jasna_preprocess_identity(raw)["version"],2)
            for change in ({"context":"grid"},{"mode":"remosaic"},{"gridRetry":True},{"smallRegionRetry":True},{"remosaicFallback":"true"},{"fallbackExpansion":129}):
                with self.subTest(change=change),self.assertRaises(ValueError):worker.jasna_preprocess_settings({**profile,"preprocess":{**profile["preprocess"],**change}})

    def remosaic_profile(self,root):
        profile=self.profile(root,"remosaic")
        y,x=np.indices((300,400));pixels=np.stack(((x*3)%256,(y*5)%256,((x+y)*7)%256,np.full_like(x,120)),axis=2).astype(np.uint8)
        pixels[55,45,3]=0
        Image.fromarray(pixels,"RGBA").save(profile["input"])
        profile.update(operation="batch",imageRegions=[[40,50,104,114],[180,160,220,200]])
        profile["preprocess"].update(context="regions",padding=512,mosaicBlockSize=8,mosaicRetryExpansion=16)
        profile["jobs"]=[{"id":"one","input":profile["input"]}]
        return profile

    def test_remosaic_is_colour_averaged_and_limited_to_masks(self):
        with tempfile.TemporaryDirectory() as directory:
            profile=self.remosaic_profile(Path(directory));before=Path(profile["input"]).read_bytes()
            with Image.open(profile["input"]) as original:
                result=worker.jasna_remosaic_image(original,profile["imageRegions"],8)
                try:
                    source=np.array(original);pixels=np.array(result);known=np.zeros(source.shape[:2],bool)
                    for l,t,r,b in profile["imageRegions"]:known[t:b,l:r]=True
                    np.testing.assert_array_equal(pixels[~known],source[~known]);np.testing.assert_array_equal(pixels[:,:,3],source[:,:,3])
                    self.assertTrue(np.any(pixels[known,:3]!=source[known,:3]))
                    block=pixels[50:58,40:48,:3];self.assertTrue(np.all(block==block[0,0]));np.testing.assert_allclose(block[0,0],source[50:58,40:48,:3].mean(axis=(0,1)),atol=1)
                finally:result.close()
            self.assertEqual(Path(profile["input"]).read_bytes(),before)

    def test_remosaic_undetected_outputs_restore_original_after_one_expansion(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.remosaic_profile(root);original=Path(profile["input"]).read_bytes();commands=[]
            def untouched(command,cwd,**kwargs):
                commands.append(command);inputs=Path(command[command.index("--input")+1]);outputs=Path(command[command.index("--output")+1])
                for path in inputs.iterdir():
                    with Image.open(path) as image:
                        for target in worker.jasna_variant_paths(outputs/path.name,2):image.save(target)
                return 0,"No mosaics detected"
            with patch.object(worker,"run_jasna_command",side_effect=untouched):result=worker.process_jasna(profile)["items"][0]
            self.assertNotIn("error",result);self.assertEqual(len(commands),2);self.assertTrue(result["unchanged"]);self.assertEqual(result["repair"]["changed"],0)
            for path in result["paths"]:
                with Image.open(path) as output,Image.open(profile["input"]) as source:np.testing.assert_array_equal(np.array(output),np.array(source))
            self.assertEqual(Path(profile["input"]).read_bytes(),original)
            self.assertEqual(list((root/"state").glob("preprocess-*")),[]);self.assertEqual(list((root/"state").glob("remosaic-*")),[])

    def test_remosaic_batches_retry_only_missing_regions_and_preserve_first_pass(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.remosaic_profile(root);second=root/"second.png";second.write_bytes(Path(profile["input"]).read_bytes());profile["jobs"].append({"id":"two","input":str(second)})
            calls=[];staged=[];completed=[]
            def official(command,cwd,**kwargs):
                calls.append(command);inputs=Path(command[command.index("--input")+1]);outputs=Path(command[command.index("--output")+1]);files=sorted(inputs.iterdir());self.assertEqual(len(files),4 if len(calls)==1 else 2)
                for path in files:
                    with Image.open(path) as image:
                        staged.append(np.array(image));
                        for variant,target in enumerate(worker.jasna_variant_paths(outputs/path.name,2)):
                            result=image.copy()
                            if len(calls)==1:
                                result.paste((201,202,203,255),(44,54,52,62))
                                if variant==1:result.paste((101,102,103,255),(184,164,192,172))
                            else:
                                result.putpixel((46,56),(9,9,9,255));result.putpixel((185,165),(231,232,233,255));result.putpixel((170,150),(200,190,180,255))
                            result.save(target);result.close()
                return 0,"official"
            with patch.object(worker,"run_jasna_command",side_effect=official):
                result=worker.jasna_batch(profile,on_item=lambda event:completed.append(event) if event.get("result") else None)
            self.assertEqual(len(calls),2);self.assertEqual(len(completed),2);self.assertTrue(all("error" not in item for item in result["items"]))
            with Image.open(profile["input"]) as source:before=np.array(source)
            self.assertEqual(np.any(staged[4][:,:,:3]!=before[:,:,:3],axis=2).nonzero()[1].min(),164)
            for item in result["items"]:
                for variant,path in enumerate(item["paths"]):
                    with Image.open(path) as image:pixels=np.array(image)
                    np.testing.assert_array_equal(pixels[:,:,3],before[:,:,3]);np.testing.assert_array_equal(pixels[56,46,:3],[201,202,203])
                    np.testing.assert_array_equal(pixels[165,185,:3],[231,232,233] if variant==0 else [101,102,103])
                    if variant==0:self.assertFalse(np.array_equal(pixels[150,170,:3],before[150,170,:3]))
                    else:np.testing.assert_array_equal(pixels[150,170,:3],before[150,170,:3])
                    self.assertEqual(item["repair"]["attempts"][0]["regionIndices"],[1])

    def test_remosaic_requires_masks_and_tracks_block_expansion_and_geometry(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.remosaic_profile(root);base=worker.jasna_preprocess_identity(profile)
            for changed in [{"imageRegions":[[41,50,104,114]]},{"preprocess":{**profile["preprocess"],"mosaicBlockSize":16}},{"preprocess":{**profile["preprocess"],"mosaicRetryExpansion":8}}]:self.assertNotEqual(base,worker.jasna_preprocess_identity({**profile,**changed}))
            for value in [{"mosaicBlockSize":1},{"mosaicBlockSize":129},{"mosaicRetryExpansion":-1},{"mosaicRetryExpansion":129}]:
                with self.assertRaises(ValueError):worker.jasna_preprocess_settings({"preprocess":{"mode":"remosaic",**value}})
            profile["imageRegions"]=[]
            with patch.object(worker,"run_jasna_command") as native:result=worker.process_jasna(profile)["items"][0]
            self.assertIn("已有蒙版",result["error"]);native.assert_not_called()

    def test_remosaic_skips_unneeded_retry_and_keeps_baseline_if_retry_fails(self):
        for retry_failure in (False,True):
            with self.subTest(retry_failure=retry_failure),tempfile.TemporaryDirectory() as directory:
                root=Path(directory);profile=self.remosaic_profile(root);calls=[]
                def native(command,cwd,**kwargs):
                    calls.append(command)
                    if len(calls)>1:return 1,"retry failed"
                    inputs=Path(command[command.index("--input")+1]);outputs=Path(command[command.index("--output")+1])
                    for path in inputs.iterdir():
                        with Image.open(path) as source:
                            for target in worker.jasna_variant_paths(outputs/path.name,2):
                                result=source.copy();result.paste((201,202,203,255),(44,54,52,62))
                                if not retry_failure:result.paste((101,102,103,255),(184,164,192,172))
                                result.save(target);result.close()
                    return 0,"baseline"
                with patch.object(worker,"run_jasna_command",side_effect=native):result=worker.process_jasna(profile)["items"][0]
                self.assertEqual(len(calls),2 if retry_failure else 1)
                self.assertEqual("error" in result,retry_failure)
                for path in result["paths"]:
                    with Image.open(path) as image:self.assertEqual(image.getpixel((46,56)),(201,202,203,120))
                self.assertEqual(list((root/"state").glob("preprocess-*")),[]);self.assertEqual(list((root/"state").glob("remosaic-*")),[])

    def test_remosaic_scheme_batch_forwards_masks_and_does_not_leave_artificial_changes(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.remosaic_profile(root);profile["cli"]["--sd15-variants"]="1"
            uploads=root/"state/scheme-uploads";uploads.mkdir(parents=True);jobs=[];commands=[]
            for index,box in enumerate(([20,20,40,40],[350,250,370,270])):
                path=uploads/(str(index)+".bin");path.write_bytes(Path(profile["input"]).read_bytes());jobs.append({"id":str(index),"input":str(path),"regions":[{"box":box}]})
            profile.update(operation="scheme-image-batch",jobs=jobs)
            def native(command,cwd,**kwargs):
                commands.append(command);inputs=Path(command[command.index("--input")+1]);outputs=Path(command[command.index("--output")+1])
                for path in inputs.iterdir():
                    with Image.open(path) as image:image.save(outputs/path.name)
                return 0,"No mosaics detected"
            with patch.object(worker,"run_jasna_command",side_effect=native):result=worker.jasna_scheme_image_batch(profile)
            self.assertEqual(len(commands),2);self.assertTrue(all("error" not in item for item in result["items"]))
            self.assertNotEqual(result["items"][0]["cacheKey"],result["items"][1]["cacheKey"])
            events=[json.loads(call.args[1].removeprefix("JASNA_SCHEME_ITEM ")) for call in self.events.call_args_list if str(call.args[1]).startswith("JASNA_SCHEME_ITEM ")]
            images=[event["result"]["image"] for event in events if "result" in event]
            self.assertEqual(len(images),2)
            for data in images:
                with Image.open(io.BytesIO(worker.base64.b64decode(data))) as image,Image.open(profile["input"]) as original:np.testing.assert_array_equal(np.array(image),np.array(original))

    def test_small_region_retry_preserves_scale_pixels_alpha_and_variant_eligibility(self):
        for mode in ("regions","hybrid"):
            with self.subTest(mode=mode),tempfile.TemporaryDirectory() as directory:
                root=Path(directory);source=root/"source.png";Image.new("RGBA",(640,640),(20,40,60,120)).save(source)
                boxes=[[100,100,140,140],[160,100,200,140],[300,100,430,230],[100,300,140,340]]
                profile={"input":str(source),"stateDirectory":str(root/"state"),"imageRegions":boxes,
                         "preprocess":{"mode":mode,"minimumSize":512,"padding":96,"feather":32,"smallRegionRetry":True}}
                entry={"id":"one","input":str(source),"output":str(root/"result.png"),"count":2,"profile":profile}
                calls=[];completed=[];progress=[];baseline=[]
                def native(entries,**kwargs):
                    calls.append(entries)
                    current=entries[0];paths=worker.jasna_variant_paths(Path(current["output"]),2)
                    for variant,path in enumerate(paths):
                        path.parent.mkdir(parents=True,exist_ok=True)
                        with Image.open(source) as image:picture=image.copy()
                        if len(calls)==1:
                            picture.paste((90,70,60,120),(160,100,200,140)) # strong small, never retried
                            picture.putpixel((100,100),(21,40,60,120)) # weak pixel must survive
                            if variant==1:picture.paste((90,70,60,120),(100,100,140,140))
                            baseline.append(np.array(picture))
                        else:picture.paste((180,100,80,255),(0,0,640,640))
                        picture.save(path)
                    if kwargs.get("on_progress"):kwargs["on_progress"]("one","sample",part=1,parts=1)
                    value={"path":str(paths[0]),"paths":[str(path) for path in paths],"log":"mock"}
                    kwargs["on_item"]("one",value);return {"one":value}
                with patch.object(worker,"jasna_preprocess_batch_once",side_effect=native):
                    result=worker.jasna_preprocess_batch([entry],on_item=lambda *args:completed.append(args),on_progress=lambda *args,**kw:progress.append(kw))["one"]
                self.assertNotIn("error",result);self.assertEqual(len(completed),1)
                self.assertEqual(calls[0][0]["profile"]["preprocess"]["minimumSize"],512)
                retry=calls[1][0]["profile"];self.assertEqual(retry["imageRegions"],[boxes[0],boxes[3]])
                self.assertEqual(retry["preprocess"]["minimumSize"],256);self.assertFalse(retry["preprocess"]["smallRegionRetry"])
                self.assertEqual(result["repair"]["attempts"][-1]["regionIndices"],[0,3])
                self.assertEqual(progress[-1]["phase"],"小区域256补检")
                for variant,path in enumerate(result["paths"]):
                    after=np.array(Image.open(path));before=baseline[variant]
                    changed=np.any(before[:,:,:3]!=[20,40,60],axis=2)
                    np.testing.assert_array_equal(after[changed],before[changed])
                    np.testing.assert_array_equal(after[100:230,300:430],before[100:230,300:430]) # large unchanged
                    self.assertEqual(tuple(after[0,0]),(20,40,60,120));self.assertTrue(np.all(after[:,:,3]==120))
                    self.assertEqual(tuple(after[320,120]),(180,100,80,120))
                self.assertNotEqual(worker.jasna_preprocess_identity(profile),worker.jasna_preprocess_identity({**profile,"preprocess":{**profile["preprocess"],"smallRegionRetry":False}}))

    def test_small_retry_skips_equal_crops_and_reports_retry_failure_once(self):
        for size,fail in (((200,200),False),((640,640),True)):
            with self.subTest(size=size),tempfile.TemporaryDirectory() as directory:
                root=Path(directory);source=root/"source.png";Image.new("RGB",size,(20,40,60)).save(source)
                profile={"input":str(source),"stateDirectory":str(root/"state"),"imageRegions":[[50,50,70,70]],
                         "preprocess":{"mode":"regions","minimumSize":512,"padding":96,"feather":32,"smallRegionRetry":True}}
                entry={"id":"one","input":str(source),"output":str(root/"out.png"),"count":1,"profile":profile};calls=[];events=[]
                def native(entries,**kwargs):
                    calls.append(entries);current=entries[0]
                    if len(calls)>1:value={"error":"mock failure"}
                    else:
                        Path(current["output"]).write_bytes(source.read_bytes())
                        value={"paths":[current["output"]],"path":current["output"],"log":"base"}
                    kwargs["on_item"]("one",value);return {"one":value}
                with patch.object(worker,"jasna_preprocess_batch_once",side_effect=native):
                    result=worker.jasna_preprocess_batch([entry],on_item=lambda *args:events.append(args))["one"]
                self.assertEqual(len(events),1);self.assertEqual(len(calls),2 if fail else 1)
                self.assertEqual(Path(result["path"]).read_bytes(),source.read_bytes())
                if fail:self.assertIn("保留此前结果",result["error"])

    def test_small_retry_real_crop_dispatch_and_completion(self):
        for mode in ("regions","hybrid"):
            with self.subTest(mode=mode),tempfile.TemporaryDirectory() as directory:
                root=Path(directory);profile=self.hybrid_profile(root)
                Image.new("RGBA",(640,640),(22,44,66,120)).save(profile["input"])
                profile["preprocess"].update(mode=mode,minimumSize=512,smallRegionRetry=True)
                profile["imageRegions"]=[[100,100,140,140],[300,100,430,230]]
                profile["jobs"][0]["imageRegions"]=profile["imageRegions"]
                sizes=[]
                def official(command,cwd,**kwargs):
                    inputs=Path(command[command.index("--input")+1]);outputs=Path(command[command.index("--output")+1]);current=[]
                    for path in sorted(inputs.iterdir()):
                        with Image.open(path) as image:
                            current.append(image.size);result=image.convert("RGB")
                            if image.width==256:result.paste((180,100,80),(0,0,*image.size))
                            result.save(outputs/path.name)
                    sizes.append(current);return 0,"mock official"
                with patch.object(worker,"run_jasna_command",side_effect=official):result=worker.jasna_batch(profile)["items"][0]
                self.assertNotIn("error",result);self.assertEqual(sizes,([[(640,640)]] if mode=="hybrid" else [])+[[(512,512),(512,512)],[(256,256)]])
                self.assertEqual(result["repair"]["attempts"][-1]["kind"],"small-region")
                self.assertEqual(result["repair"]["variants"][0]["regions"][1]["changedFrac"],0)


    def test_hybrid_reuses_whole_result_and_only_runs_missing_crops(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.hybrid_profile(root)
            cached=root/"whole-result.png"
            with Image.open(profile["input"]) as original:
                image=original.convert("RGBA")
                image.paste((111,90,120,120),(50,50,70,70));image.save(cached)
            prior=cached.read_bytes()
            profile["jobs"][0]["baseline"]={"paths":[str(cached)],"log":"previous whole run"}
            with patch.object(worker,"run_jasna_command",side_effect=self.hybrid_official):result=worker.jasna_batch(profile)["items"][0]
            self.assertNotIn("error",result);self.assertTrue(result["baselineReused"])
            self.assertEqual(len(self.commands),1,"only the missing-region crop stage starts official Jasna")
            self.assertEqual(result["repair"]["baseline"]["changed"],1)
            self.assertEqual(result["repair"]["attempts"][0]["regionIndices"],[1,2])
            with Image.open(result["path"]) as image:self.assertEqual(image.getpixel((60,60)),(111,90,120,120))
            self.assertEqual(cached.read_bytes(),prior,"the earlier configuration archive remains unchanged")

    def test_missing_reused_whole_result_reports_error_without_silent_restart(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.hybrid_profile(root)
            profile["jobs"][0]["baseline"]={"paths":[str(root/"missing.png")]}
            with patch.object(worker,"run_jasna_command") as official:result=worker.jasna_batch(profile)["items"][0]
            official.assert_not_called();self.assertIn("复用的整图结果缺失",result["error"])

    def test_current_image_progress_maps_crops_and_hybrid_phases(self):
        for hybrid in (False, True):
            with self.subTest(hybrid=hybrid), tempfile.TemporaryDirectory() as directory:
                root=Path(directory);profile=self.hybrid_profile(root)
                if not hybrid:profile["preprocess"]["mode"]="regions"
                second=root/"second.png";second.write_bytes(Path(profile["input"]).read_bytes())
                profile["jobs"].append({"id":"two","input":str(second),"imageRegions":profile["imageRegions"]})
                observed=[];starts=[]
                def official(command,cwd,**kwargs):
                    inputs=Path(command[command.index("--input")+1]);outputs=Path(command[command.index("--output")+1])
                    files=sorted(inputs.iterdir())
                    for index,path in enumerate(files):
                        kwargs["on_line"](f"[{index+1}/{len(files)}] Processing {path.name} -> {path.name}")
                        kwargs["on_line"]("Sampling: 20%|##        | 7/35 [00:01<00:04, 6.0it/s]")
                        with Image.open(path) as image:image.save(outputs/path.name)
                        if kwargs.get("on_tick"):kwargs["on_tick"]()
                    return 0,"done"
                def emitted(kind,value,*args):
                    if str(value).startswith("JASNA_ITEM "):
                        event=json.loads(value.removeprefix("JASNA_ITEM "))
                        if event.get("progress"):observed.append(event)
                        if event.get("running"):starts.append(event["id"])
                with patch.object(worker,"run_jasna_command",side_effect=official),patch.object(worker,"emit",side_effect=emitted):
                    result=worker.jasna_batch(profile)
                self.assertTrue(all("error" not in item for item in result["items"]))
                sampling=[item for item in observed if item["progress"]["detail"].startswith("Sampling:")]
                self.assertEqual({item["id"] for item in sampling},{"one","two"})
                self.assertEqual(sorted(starts),["one","two"],"each original starts its timer only once")
                self.assertEqual({item["progress"]["parts"] for item in sampling},{1,3} if hybrid else {3})
                if hybrid:self.assertEqual({item["progress"]["phase"] for item in sampling},{"整图处理","逐框补检"})

    def setUp(self):
        quiet=patch.object(worker,"emit");self.events=quiet.start();self.addCleanup(quiet.stop)
        self.commands=[]
    def official(self,command,cwd,**kwargs):
        self.commands.append(command)
        source=Path(command[command.index("--input")+1]);output=Path(command[command.index("--output")+1])
        files=sorted(source.iterdir()) if source.is_dir() else [source]
        count=int(command[command.index("--sd15-variants")+1]) if "--sd15-variants" in command else 1
        seed=int(command[command.index("--sd15-seed")+1])
        for path in files:
            with Image.open(path) as image:size=image.size
            target=output/(path.stem+".png") if source.is_dir() else output
            for index,result in enumerate(worker.jasna_variant_paths(target,count)):
                Image.new("RGB",size,((seed+index)%256,90,120)).save(result)
        return 0,"done"
    def profile(self,root,mode="tiles"):
        source=root/"image.png";Image.new("RGBA",(400,300),(22,44,66,120)).save(source)
        return {"executable":sys.executable,"input":str(source),"seed":111,"stateDirectory":str(root/"state"),
                "outputDirectory":str(root/"out"),"operation":"image-preview-batch","cli":{"--sd15-variants":"2"},
                "preprocess":{"mode":mode,"tileSize":256,"overlap":64,"feather":16,"padding":32,"minimumSize":256}}
    def hybrid_profile(self,root):
        profile=self.profile(root,"hybrid")
        profile.update(operation="batch",steps=35,strength=.6,imageRegions=[[50,50,70,70],[150,100,170,120],[300,200,320,220]],
                       cli={"--sd15-variants":"1","--detection-model":"rfdetr-v6-large","--detection-score-threshold":"0.25","--sd15-freeu":True})
        profile["jobs"]=[{"id":"one","input":profile["input"],"imageRegions":profile["imageRegions"]}]
        return profile
    def hybrid_official(self,command,cwd,**kwargs):
        self.commands.append(command)
        inputs=Path(command[command.index("--input")+1]);outputs=Path(command[command.index("--output")+1])
        files=sorted(inputs.iterdir())
        for index,path in enumerate(files):
            with Image.open(path) as image:
                result=image.convert("RGBA")
                if image.size==(400,300):
                    for y in range(50,70):
                        for x in range(50,70):result.putpixel((x,y),(111,90,120,120))
                    result.putpixel((5,5),(77,88,99,120))
                elif index==0:
                    result=Image.new("RGBA",image.size,(140,120,100,120))
                result.save(outputs/path.name)
        return 0,"official"
    def test_hybrid_retries_only_missing_regions_and_preserves_baseline(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.hybrid_profile(root)
            with patch.object(worker,"run_jasna_command",side_effect=self.hybrid_official):result=worker.process_jasna(profile)["items"][0]
            self.assertNotIn("error",result)
            self.assertEqual(len(self.commands),2)
            self.assertEqual([float(command[command.index("--detection-score-threshold")+1]) for command in self.commands],[.25,.25])
            for command in self.commands:
                self.assertEqual(command[command.index("--sd15-steps")+1],"35")
                self.assertEqual(command[command.index("--sd15-strength")+1],"0.6")
                self.assertEqual(command[command.index("--sd15-seed")+1],"111")
            report=result["repair"]
            self.assertEqual([attempt["regionIndices"] for attempt in report["attempts"]],[[1,2]])
            self.assertEqual([attempt["centered"] for attempt in report["attempts"]],[False])
            self.assertEqual(set(report["phaseTimings"]),{"wholeMs","retryMs"})
            self.assertEqual(report["baseline"]["changed"],1);self.assertEqual(report["changed"],2)
            pixels=np.asarray(Image.open(result["path"]))
            self.assertEqual(tuple(pixels[60,60]),(111,90,120,120))
            self.assertEqual(tuple(pixels[5,5]),(77,88,99,120))
            self.assertEqual(tuple(pixels[110,160]),(140,120,100,120))
            self.assertEqual(tuple(pixels[210,310]),(22,44,66,120))
    def test_hybrid_retry_failure_keeps_whole_image_output(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.hybrid_profile(root)
            def official(command,cwd,**kwargs):
                if self.commands:return 1,"official failed"
                return self.hybrid_official(command,cwd,**kwargs)
            with patch.object(worker,"run_jasna_command",side_effect=official):result=worker.process_jasna(profile)["items"][0]
            self.assertIn("保留此前结果",result["error"])
            self.assertTrue(Path(result["path"]).is_file())
            self.assertEqual(result["repair"]["changed"],1)
            self.assertEqual(tuple(np.asarray(Image.open(result["path"]))[60,60]),(111,90,120,120))
    def test_hybrid_keeps_the_configured_threshold_for_one_retry(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.hybrid_profile(root);profile["cli"]["--detection-score-threshold"]="0.10"
            with patch.object(worker,"run_jasna_command",side_effect=self.hybrid_official):result=worker.process_jasna(profile)["items"][0]
            self.assertEqual(len(self.commands),2);self.assertEqual(result["repair"]["changed"],2)
            self.assertEqual(len(result["repair"]["attempts"]),1)
    def test_hybrid_without_known_boxes_never_crops(self):
        with tempfile.TemporaryDirectory() as directory:
            profile=self.profile(Path(directory),"hybrid");profile.update(operation="batch",jobs=[{"id":"one","input":profile["input"]}])
            with patch.object(worker,"run_jasna_command",side_effect=self.official):result=worker.process_jasna(profile)["items"][0]
            self.assertEqual(len(self.commands),1);self.assertNotIn("repair",result)
    def test_hybrid_variants_merge_only_their_own_missing_regions(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.hybrid_profile(root);profile["cli"]["--sd15-variants"]="2";profile["jobs"][0]["imageRegions"]=[[50,50,70,70]]
            def official(command,cwd,**kwargs):
                self.commands.append(command);inputs=Path(command[command.index("--input")+1]);outputs=Path(command[command.index("--output")+1])
                for path in inputs.iterdir():
                    with Image.open(path) as image:
                        for index,target in enumerate(worker.jasna_variant_paths(outputs/path.name,2)):
                            result=image.copy()
                            if image.size==(400,300) and index==0:result=Image.new("RGBA",image.size,(111,90,120,120))
                            if image.size!=(400,300):result=Image.new("RGBA",image.size,(222,180,160,120))
                            result.save(target)
                return 0,"official"
            with patch.object(worker,"run_jasna_command",side_effect=official):result=worker.process_jasna(profile)["items"][0]
            self.assertEqual(len(self.commands),2)
            self.assertEqual(tuple(np.asarray(Image.open(result["paths"][0]))[60,60]),(111,90,120,120))
            self.assertEqual(tuple(np.asarray(Image.open(result["paths"][1]))[60,60]),(222,180,160,120))
    def test_preprocessed_original_progress_streams_before_silent_process_exit(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.profile(root)
            Image.new("RGBA",(512,256),(22,44,66,120)).save(profile["input"])
            other=root/"other.png";Image.new("RGBA",(512,256),(50,60,70,255)).save(other)
            profile.update(operation="batch",preprocess={"mode":"tiles","tileSize":256,"overlap":0,"feather":0},
                jobs=[{"id":"one","input":profile["input"]},{"id":"two","input":str(other)}])
            marker=root/"producer-ended";completed=[];calls=[]
            actual_run=worker.run_jasna_command
            script="""import sys,time
from pathlib import Path
from PIL import Image
source,output=Path(sys.argv[1]),Path(sys.argv[2])
count=int(sys.argv[3])
for path in sorted(source.iterdir()):
    with Image.open(path) as image:size=image.size
    for index in range(count):
        target=output/(path.stem+('_v'+str(index+1) if count>1 else '')+'.png')
        Image.new('RGB',size,(111+index,90,120)).save(target)
        time.sleep(.18)
Path(sys.argv[4]).write_text('done')
"""
            def official(command,cwd,**kwargs):
                calls.append(command)
                source=command[command.index("--input")+1];output=command[command.index("--output")+1]
                count=command[command.index("--sd15-variants")+1]
                return actual_run([sys.executable,"-c",script,source,output,count,str(marker)],cwd,**kwargs)
            def emitted(kind,value,*args):
                if not str(value).startswith("JASNA_ITEM "):return
                event=json.loads(value.removeprefix("JASNA_ITEM "))
                if "result" not in event:return
                self.assertNotIn("error",event["result"])
                self.assertEqual(len(event["result"]["paths"]),2)
                for path in event["result"]["paths"]:
                    with Image.open(path) as image:self.assertEqual(image.size,(512,256))
                completed.append(event["id"])
                if len(completed)==1:self.assertFalse(marker.exists(),"first original must complete while the official process is still running")
            with (patch.object(worker,"run_jasna_command",side_effect=official),
                  patch.object(worker,"emit",side_effect=emitted),patch.object(worker,"_RESOURCE_MONITOR") as monitor):
                result=worker.jasna_batch(profile)
            self.assertEqual(len(calls),1);self.assertEqual(completed,["one","two"])
            self.assertTrue(all("error" not in item for item in result["items"]))
            timings=[call.args for call in monitor.record_timing.call_args_list]
            self.assertEqual([stage for stage,_,_ in timings].count("cropPreparation"),2)
            self.assertEqual([stage for stage,_,_ in timings].count("pasteback"),2)
            whole=next(record for record in timings if record[0]=="officialProcess")
            first_pasteback=next(record for record in timings if record[0]=="pasteback")
            self.assertLess(first_pasteback[2],whole[2])

    def test_preprocessed_progress_waits_for_all_variants_and_keeps_completed_on_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.profile(root,"regions")
            other=root/"other.png";Image.new("RGBA",(400,300),(50,60,70,255)).save(other)
            profile.update(operation="batch",jobs=[{"id":"one","input":profile["input"]},{"id":"two","input":str(other)}])
            def completed():
                return [json.loads(call.args[1].removeprefix("JASNA_ITEM ")) for call in self.events.call_args_list
                    if str(call.args[1]).startswith("JASNA_ITEM ") and "result" in json.loads(call.args[1].removeprefix("JASNA_ITEM "))]
            def official(command,cwd,**kwargs):
                source=Path(command[command.index("--input")+1]);output=Path(command[command.index("--output")+1])
                first,second=sorted(source.iterdir())
                expected=worker.jasna_variant_paths(output/(first.stem+".png"),2)
                Image.new("RGB",(400,300),"red").save(expected[0]);kwargs["on_tick"]()
                self.assertEqual(len(completed()),0,"one variant is not a completed original")
                expected[1].write_bytes(b"partial PNG");kwargs["on_tick"]()
                self.assertEqual(len(completed()),0,"an incomplete PNG is not complete")
                Image.new("RGB",(400,300),"blue").save(expected[1]);kwargs["on_tick"]()
                self.assertEqual(len(completed()),1)
                worker.jasna_variant_paths(output/(second.stem+".png"),2)[0].write_bytes(b"partial PNG")
                kwargs["on_tick"]();self.assertEqual(len(completed()),1)
                return 1,"stopped on next image"
            with patch.object(worker,"run_jasna_command",side_effect=official):result=worker.jasna_batch(profile)
            self.assertNotIn("error",result["items"][0]);self.assertIn("error",result["items"][1])
            self.assertEqual([event["id"] for event in completed()],["one","two"])

    def test_tiles_batch_variants_preserve_size_alpha_and_cache(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.profile(root)
            with patch.object(worker,"run_jasna_command",side_effect=self.official):
                result=worker.process_jasna(profile);cached=worker.process_jasna(profile)
            self.assertEqual(len(self.commands),1);self.assertEqual(cached["generated"],0)
            self.assertEqual([entry["seed"] for entry in result["candidates"]],[111,112])
            for index,path in enumerate(result["paths"]):
                pixels=np.asarray(Image.open(path))
                self.assertEqual(pixels.shape,(300,400,4));self.assertTrue((pixels[:,:,3]==120).all())
                np.testing.assert_array_equal(pixels[:,:,:3],np.broadcast_to([111+index,90,120],pixels[:,:,:3].shape))
            self.assertEqual(list((root/"state").glob("preprocess-*")),[])
    def test_region_context_feathers_outside_and_keeps_uncovered_pixels(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.profile(root,"regions");profile["cli"]["--sd15-variants"]="1"
            profile["imageRegions"]=[[190,140,210,160]]
            with patch.object(worker,"run_jasna_command",side_effect=self.official):result=worker.process_jasna(profile)
            pixels=np.asarray(Image.open(result["path"]))
            rect=worker.jasna_preprocess_rectangles((400,300),worker.jasna_preprocess_settings(profile),profile["imageRegions"])[0]
            self.assertEqual(tuple(pixels[150,200]),(111,90,120,120));self.assertEqual(tuple(pixels[0,0]),(22,44,66,120))
            self.assertEqual(tuple(pixels[rect[1],rect[0]]),(22,44,66,120))
            self.assertEqual(tuple(pixels[rect[1]+8,rect[0]+8]),(22,44,66,120))
            self.assertTrue(22<int(pixels[150,182,0])<111)
            self.assertEqual(result["repair"]["changed"],1)
    def test_nearby_regions_keep_independent_even_identical_contexts(self):
        settings=worker.jasna_preprocess_settings({"preprocess":{"mode":"regions","padding":32,"minimumSize":256}})
        rectangles=worker.jasna_preprocess_rectangles((400,300),settings,[[1,1,20,20],[25,25,45,45]])
        self.assertEqual(len(rectangles),2)
        self.assertEqual(rectangles[0],rectangles[1])
    def test_centered_edge_context_uses_reflection_without_larger_crops(self):
        settings=worker.jasna_preprocess_settings({"preprocess":{"mode":"regions","padding":96,"minimumSize":512,"centered":True}})
        boxes=[[368,39,427,186],[369,191,429,246]]
        rectangles=worker.jasna_preprocess_rectangles((800,600),settings,boxes)
        self.assertNotEqual(rectangles[0],rectangles[1])
        for box,rect in zip(boxes,rectangles):
            self.assertEqual((rect[2]-rect[0],rect[3]-rect[1]),(512,512))
            self.assertAlmostEqual((box[1]+box[3])/2-rect[1],256,delta=.5)
        self.assertLess(rectangles[1][1],0)
        pixels=np.zeros((600,800,4),np.uint8);pixels[:,:,0]=np.arange(600)[:,None]%256;pixels[:,:,3]=120
        crop=np.asarray(worker.jasna_context_crop(Image.fromarray(pixels,"RGBA"),rectangles[1]))
        left,top,_,_=rectangles[1]
        np.testing.assert_array_equal(crop[-top,0],pixels[0,left])
        np.testing.assert_array_equal(crop[0,0],pixels[-top,left])
    def test_centered_context_pastes_only_in_bounds_target_at_each_edge(self):
        settings=worker.jasna_preprocess_settings({"preprocess":{"mode":"regions","padding":32,"minimumSize":256,"centered":True}})
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/"result.png";Image.new("RGB",(256,256),(111,90,120)).save(path)
            original=Image.new("RGBA",(400,300),(22,44,66,120))
            for box in ([1,1,20,20],[380,1,399,20],[1,280,20,299],[380,280,399,299]):
                with self.subTest(box=box):
                    rect=worker.jasna_preprocess_rectangles(original.size,settings,[box])[0]
                    pixels=np.asarray(worker.jasna_blend_preprocessed(original,[rect],[path],0,[box]))
                    left,top,right,bottom=box;allowed=np.zeros((300,400),bool);allowed[top:bottom,left:right]=True
                    self.assertTrue(np.all(pixels[top:bottom,left:right,:3]==[111,90,120]))
                    self.assertTrue(np.all(pixels[~allowed]==[22,44,66,120]))
                    self.assertTrue(np.all(pixels[:,:,3]==120))
    def test_report_matches_strict_rgb_eight_threshold_including_hidden_rgb(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);source=root/"source.png";output=root/"output.png"
            before=np.zeros((2,2,4),np.uint8);before[:,:,3]=255;before[0,0,3]=0
            after=before.copy();after[0,0,0]=1;after[0,1,0]=8;after[1,0,0]=9
            Image.fromarray(before,"RGBA").save(source);Image.fromarray(after,"RGBA").save(output)
            report=worker.jasna_output_report({"input":str(source),"imageRegions":[[0,0,2,2]]},[output])
            row=report["repair"]["variants"][0]["regions"][0]
            self.assertEqual(row["meanAbs"],1.5);self.assertEqual(row["changedFrac"],.25)
            self.assertEqual(row["pixels"],3);self.assertEqual(row["changedPixels"],2)
            self.assertEqual(report["repair"]["metricVersion"],"rgb-diff8-v1")
    def test_hidden_rgb_change_still_has_nonzero_mean_abs(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);source=root/"source.png";output=root/"output.png"
            Image.new("RGBA",(2,2),(0,0,0,0)).save(source);Image.new("RGBA",(2,2),(1,0,0,0)).save(output)
            report=worker.jasna_output_report({"input":str(source),"imageRegions":[[0,0,2,2]]},[output])
            row=report["repair"]["variants"][0]["regions"][0]
            self.assertGreater(row["meanAbs"],0);self.assertEqual(row["changedFrac"],0)
            self.assertEqual(row["state"],"changed");self.assertEqual(report["repair"]["changed"],1)
    def test_missed_region_is_not_changed_by_neighbor_feather_or_batch_log(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.profile(root,"regions")
            profile["cli"]["--sd15-variants"]="1"
            profile["imageRegions"]=[[100,100,120,120],[130,100,150,120]]
            cropped=[]
            def official(command,cwd,**kwargs):
                inputs=Path(command[command.index("--input")+1]);outputs=Path(command[command.index("--output")+1])
                for index,path in enumerate(sorted(inputs.iterdir())):
                    with Image.open(path) as image:
                        cropped.append(image.size)
                        result=Image.new("RGB",image.size,(180,90,100)) if index==0 else image.copy()
                        result.save(outputs/path.name)
                return 0,"one crop: No mosaics detected; another crop restored"
            with patch.object(worker,"run_jasna_command",side_effect=official):result=worker.process_jasna(profile)
            self.assertEqual(len(cropped),2)
            self.assertEqual(result["repair"]["state"],"partial")
            rows=result["repair"]["variants"][0]["regions"]
            self.assertEqual([row["state"] for row in rows],["changed","unchanged"])
            self.assertEqual(rows[1]["meanAbsoluteDifference"],0)
            self.assertFalse(result["unchanged"])
            pixels=np.asarray(Image.open(result["path"]))
            np.testing.assert_array_equal(pixels[100:120,130:150],np.broadcast_to([22,44,66,120],(20,20,4)))
            self.assertEqual(tuple(pixels[0,0]),(22,44,66,120))
            self.assertTrue(np.all(pixels[:,:,3]==120))
    def test_pixel_report_retains_each_variant_and_does_not_call_a_pixel_a_repair(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.profile(root,"none")
            profile["imageRegions"]=[[10,10,20,20],[30,30,40,40]]
            with Image.open(profile["input"]) as image:
                first=root/"first.png";second=root/"second.png"
                image.save(first);changed=image.copy();changed.putpixel((10,10),(12,44,66,120));changed.save(second)
            report=worker.jasna_output_report(profile,[first,second])["repair"]
            self.assertEqual((report["state"],report["changed"],report["total"]),("partial",1,4))
            row=report["variants"][1]["regions"][0]
            self.assertEqual(row["changedPixels"],1);self.assertEqual(row["pixels"],100)
            self.assertAlmostEqual(row["changedRatio"],.01)
            self.assertAlmostEqual(row["meanAbsoluteDifference"],10/300)
            self.assertEqual(report["variants"][0]["regions"][0]["state"],"unchanged")
    def test_batched_images_report_pixel_changes_independently_of_shared_log(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.profile(root,"none");profile["cli"]["--sd15-variants"]="1"
            other=root/"other.png";Image.new("RGB",(400,300),(3,4,5)).save(other)
            profile.update(operation="batch",jobs=[{"id":"one","input":profile["input"],"imageRegions":[[10,10,20,20]]},
                                                   {"id":"two","input":str(other),"imageRegions":[[10,10,20,20]]}])
            def official(command,cwd,**kwargs):
                inputs=Path(command[command.index("--input")+1]);outputs=Path(command[command.index("--output")+1])
                for index,path in enumerate(sorted(inputs.iterdir())):
                    with Image.open(path) as image:
                        result=image.copy() if index==0 else Image.new("RGB",image.size,(90,100,110))
                        result.save(outputs/path.name)
                return 0,"No mosaics detected in one image"
            with patch.object(worker,"run_jasna_command",side_effect=official):result=worker.process_jasna(profile)
            self.assertEqual([item["unchanged"] for item in result["items"]],[True,False])
            self.assertEqual([item["repair"]["state"] for item in result["items"]],["unchanged","changed"])
    def test_region_mode_without_boxes_uses_full_image(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.profile(root,"regions")
            with patch.object(worker,"run_jasna_command",side_effect=self.official):result=worker.process_jasna(profile)
            self.assertEqual(tuple(np.asarray(Image.open(result["path"]))[0,0]),(111,90,120,120))
    def test_queue_images_share_native_crop_batch(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.profile(root)
            other=root/"other.png";Image.new("RGBA",(400,300),(50,60,70,255)).save(other)
            profile.update(operation="batch",jobs=[{"id":"one","input":profile["input"]},{"id":"two","input":str(other)}])
            with patch.object(worker,"run_jasna_command",side_effect=self.official):result=worker.process_jasna(profile)
            self.assertEqual(len(self.commands),1);self.assertTrue(all("error" not in entry for entry in result["items"]))
            self.assertEqual([len(entry["paths"]) for entry in result["items"]],[2,2])
    def test_settings_reject_empty_and_incompatible_geometry(self):
        for settings in ({"mode":"bad"},{"mode":"tiles","tileSize":""},{"mode":"tiles","tileSize":256,"overlap":256},
                         {"mode":"tiles","overlap":0,"feather":1},{"mode":"regions","minimumSize":12}):
            with self.subTest(settings=settings),self.assertRaises(ValueError):worker.jasna_preprocess_settings({"preprocess":settings})
        self.assertEqual(len(worker.jasna_preprocess_rectangles((3840,2160),worker.jasna_preprocess_settings({"preprocess":{"mode":"tiles"}}),[])),15)
    def test_preprocessing_and_region_geometry_affect_identity(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.profile(root,"regions")
            profile["imageRegions"]=[[20,20,40,40]]
            first=worker.jasna_preview_plan(profile)
            second=worker.jasna_preview_plan({**profile,"imageRegions":[[200,200,240,240]]})
            self.assertNotEqual(first["identity"],second["identity"])
            self.assertNotEqual(first["key"],second["key"])
            self.assertNotEqual(first["key"],worker.jasna_preview_plan({**profile,"preprocess":{"mode":"none"}})["key"])
            raw=worker.jasna_preview_parameters({**profile,"preprocess":{"mode":"none"}})
            self.assertNotIn("preprocess",raw)

    def test_scheme_regions_are_forwarded_and_distinct_masks_get_distinct_results(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);profile=self.profile(root,"regions");profile["cli"]["--sd15-variants"]="1"
            uploads=root/"state/scheme-uploads";uploads.mkdir(parents=True)
            jobs=[]
            for index,box in enumerate(([20,20,40,40],[350,250,370,270])):
                path=uploads/(str(index)+".bin");Image.new("RGBA",(400,300),(22,44,66,120)).save(path,"PNG")
                jobs.append({"id":str(index),"input":str(path),"regions":[{"box":box}]})
            profile.update(operation="scheme-image-batch",jobs=jobs)
            with patch.object(worker,"run_jasna_command",side_effect=self.official):result=worker.jasna_scheme_image_batch(profile)
            self.assertEqual(len(self.commands),1);self.assertTrue(all("error" not in item for item in result["items"]))
            self.assertNotEqual(result["items"][0]["cacheKey"],result["items"][1]["cacheKey"])
            events=[json.loads(call.args[1].removeprefix("JASNA_SCHEME_ITEM ")) for call in self.events.call_args_list if str(call.args[1]).startswith("JASNA_SCHEME_ITEM ")]
            images={event["id"]:np.asarray(Image.open(io.BytesIO(worker.base64.b64decode(event["result"]["image"])))) for event in events if "result" in event}
            self.assertEqual(int(images["0"][30,30,0]),111);self.assertEqual(int(images["1"][30,30,0]),22)
            self.assertEqual(int(images["0"][260,360,0]),22);self.assertEqual(int(images["1"][260,360,0]),111)


class JasnaMaskGuidedContracts(unittest.TestCase):
    def test_text_background_input_removes_glyphs_and_keeps_alpha_and_surroundings(self):
        source = np.full((40, 48, 4), (100, 120, 140, 192), dtype=np.uint8)
        source[14:25, 16:20, :3] = (0, 0, 0)
        source[20:24, 20:29, :3] = (0, 0, 0)
        boxes = [[12, 10, 32, 30]]
        with Image.fromarray(source) as original, worker.jasna_text_background_input(original, boxes) as result:
            before, after = np.asarray(original), np.asarray(result)
        unselected = np.ones((40, 48), dtype=bool)
        unselected[10:30, 12:32] = False
        np.testing.assert_array_equal(before[unselected], after[unselected])
        np.testing.assert_array_equal(before[:, :, 3], after[:, :, 3])
        self.assertEqual(before[16, 18, 0], 0)
        self.assertGreater(after[16, 18, 0], 90)

    def test_game_redraw_only_publishes_changed_mask_pixels_outside_protected_text(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = Image.new("RGBA", (12, 12), (20, 30, 40, 145))
            encoded = io.BytesIO()
            source.save(encoded, "PNG")
            generated = root / "candidate.png"
            Image.new("RGB", source.size, (40, 50, 60)).save(generated)
            data = {"profile":{"detectionMode":"mask-repair","gameRedraw":True,"keep":[[4,4,6,7]]},
                    "image":worker.base64.b64encode(encoded.getvalue()).decode(),"regions":[{"box":[2,2,9,9]}]}
            preview = {"detection":{"matchedTargets":1},"log":"","path":str(generated)}
            with patch.object(worker,"jasna_scheme_source",return_value=root/"input.png"), patch.object(worker,"jasna_preview",return_value=preview):
                result = worker.jasna_scheme_image(data)
                pixels = np.array(Image.open(io.BytesIO(worker.base64.b64decode(result["image"]))))
                expected = np.array(source)
                expected[2:9,2:9,:3] = (40,50,60)
                expected[4:7,4:6,:3] = (20,30,40)
                np.testing.assert_array_equal(expected,pixels)
                preview["detection"]["matchedTargets"] = 0
                with self.assertRaisesRegex(ValueError,"未识别"):worker.jasna_scheme_image(data)

    def setUp(self):
        quiet=patch.object(worker,'emit');quiet.start();self.addCleanup(quiet.stop)

    def encoded(self,size,box,score=.9):
        w,h=size;mask=np.zeros((h,w),np.uint8);l,t,r,b=box;mask[t:b,l:r]=1
        return {'box':[0,0,w,h],'score':score,'class':1,'maskNonempty':True,'components':[],
                'maskData':{'shape':[h,w],'bits':worker.base64.b64encode(np.packbits(mask,bitorder='little').tobytes()).decode('ascii')}}

    def test_coverage_uses_actual_segmentation_not_large_box_or_rgb(self):
        alpha=Image.new('L',(32,32),255);box=[8,8,16,16]
        p=self.encoded((32,32),[0,0,4,4])
        self.assertEqual(worker.jasna_mask_coverage([p],box,(32,32),alpha)[0],0)
        p=self.encoded((32,32),box,.25);self.assertEqual(worker.jasna_mask_coverage([p],box,(32,32),alpha)[0],0)
        p=self.encoded((32,32),box);self.assertEqual(worker.jasna_mask_coverage([p],box,(32,32),alpha)[0],1)
        del p['maskData']
        with self.assertRaisesRegex(ValueError,'真实分割'):worker.jasna_mask_coverage([p],box,(32,32),alpha)

    def test_only_missed_targets_progress_and_each_stage_starts_from_original(self):
        yy,xx=np.indices((96,96));pixels=np.zeros((96,96,4),np.uint8);pixels[:,:,0]=xx*2;pixels[:,:,1]=yy*2;pixels[:,:,2]=(xx+yy)%255;pixels[:,:,3]=255
        image=Image.fromarray(pixels,'RGBA');before=image.tobytes();boxes=[[8,8,16,16],[28,8,36,16],[48,8,56,16],[68,8,76,16]];calls=[];staging=[]
        outer=self
        class Detector:
            def detect(self,picture):
                calls.append(np.asarray(picture).copy());success={1:boxes[0],3:boxes[1],6:boxes[2]}
                return ([outer.encoded(picture.size,success[len(calls)])] if len(calls) in success else []),[]
        original_function=worker.jasna_remosaic_image
        def marked(original,regions,block):staging.append(original.tobytes());return original_function(original,regions,block)
        settings=worker.jasna_preprocess_settings({'detectionMode':'mask-detect'})
        with patch.object(worker,'jasna_remosaic_image',side_effect=marked):report=worker.jasna_detect_mask_guided(image,boxes,settings,Detector(),lambda _:None)
        self.assertEqual([len(t['attempts']) for t in report['targets']],[1,2,3,3]);self.assertEqual(len(calls),9)
        self.assertEqual((report['rawHits'],report['remosaicHits'],report['expandedHits'],report['unresolved']),(1,1,1,1))
        self.assertTrue(all(value==before for value in staging));self.assertEqual(image.tobytes(),before)
        for target in report['targets']:self.assertTrue(all(call['stage'] in ('original','remosaic','expanded') for call in target['attempts']))
        self.assertEqual(report['targets'][2]['attempts'][-1]['mosaicBox'],[32,0,72,32])
        self.assertTrue(report['usesProvidedRegions']);self.assertTrue(report['oldPredictionsPreserved'])

    def test_partial_target_recognition_stops_retry_and_flags_localization(self):
        image=Image.new('RGBA',(32,32),'white');outer=self;calls=[]
        class Detector:
            def detect(self,picture):
                calls.append(picture.size)
                return [outer.encoded(picture.size,[8,8,10,10])],[]
        settings=worker.jasna_preprocess_settings({'detectionMode':'mask-detect'})
        with patch.object(worker,'jasna_remosaic_image') as remosaic:
            report=worker.jasna_detect_mask_guided(image,[[8,8,16,16]],settings,Detector(),lambda _:None)
        self.assertEqual(len(calls),1);remosaic.assert_not_called()
        self.assertEqual(report['rawHits'],1);self.assertEqual(report['unresolved'],0)
        self.assertEqual(report['localizationReview'],1)
        self.assertEqual(report['targets'][0]['maskCoverage'],.0625)

    def test_missing_masks_do_not_start_detector_or_fall_back_to_grid(self):
        with tempfile.TemporaryDirectory() as directory:
            e={'id':'one','count':1,'input':str(Path(directory)/'missing.png'),'output':str(Path(directory)/'out.png'),
               'profile':{'detectionMode':'mask-detect','stateDirectory':directory}}
            with patch.object(worker,'jasna_detection_engine') as engine:result=worker.jasna_automatic_batch([e])['one']
            engine.assert_not_called();self.assertIn('需要已有蒙版',result['error'])

    def test_mask_identity_tracks_targets_blocks_expansion_and_rejects_zero_expansion(self):
        p={'detectionMode':'mask-detect','imageRegions':[[1,2,3,4]]};a=worker.jasna_preprocess_identity(p)
        self.assertNotEqual(a,worker.jasna_preprocess_identity({**p,'imageRegions':[[2,3,4,5]]}))
        self.assertFalse(a['queryRefine']);self.assertTrue(a['maskGuided'])
        for value in [0,129,True,'']:
            with self.assertRaises(ValueError):worker.jasna_preprocess_settings({**p,'preprocess':{'mosaicRetryExpansion':value}})

    def test_mask_repair_batches_resolved_targets_and_does_not_save_temporary_mosaics(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);yy,xx=np.indices((32,32));pixels=np.zeros((32,32,4),np.uint8)
            pixels[:,:,0]=xx*7;pixels[:,:,1]=yy*7;pixels[:,:,2]=(xx+yy)*3;pixels[:,:,3]=160
            source=root/'input.png';Image.fromarray(pixels,'RGBA').save(source);source_bytes=source.read_bytes()
            boxes=[[2,2,8,8],[10,2,16,8],[18,2,24,8],[2,18,8,24]];targets=[]
            for index,stage in enumerate(['original','remosaic','expanded',None]):
                targets.append({'index':index,'box':boxes[index],'rectangle':[0,0,32,32],'matched':stage is not None,'resolvedStage':stage,
                                'mosaicBox':None if stage=='original' else boxes[index] if stage=='remosaic' else [10,0,32,16]})
            report={'baseline':[{'box':boxes[0]}],'predictions':[{'box':box} for box in boxes[:3]],'targets':targets,'rawHits':1,'remosaicHits':1,'expandedHits':1,'unresolved':1}
            profile={'executable':sys.executable,'stateDirectory':str(root/'state'),'detectionMode':'mask-repair','imageRegions':boxes}
            entry={'id':'one','input':str(source),'output':str(root/'output.png'),'count':1,'profile':profile}
            @contextlib.contextmanager
            def engine(_):yield None,None,None
            calls=[];progress_events=[]
            def on_progress(identifier,detail,**values):
                self.assertEqual(identifier,entry['id'])
                progress_events.append((detail,values))
            def official(command,cwd,**kwargs):
                calls.append(command);inputs=Path(command[command.index('--input')+1]);outputs=Path(command[command.index('--output')+1])
                paths=sorted(inputs.glob('*.png'));self.assertEqual(len(paths),3)
                for index,path in enumerate(paths,1):
                    kwargs['on_line'](f'[{index}/3] Processing {path.name} -> {path.name}')
                    (outputs/path.name).write_bytes(path.read_bytes())
                return 0,'No mosaics detected; unchanged'
            with patch.object(worker,'jasna_detection_engine',side_effect=engine),patch.object(worker,'jasna_detect_mask_guided',return_value=report),patch.object(worker,'run_jasna_command',side_effect=official):
                result=worker.jasna_automatic_batch([entry],on_progress=on_progress)['one']
            self.assertNotIn('error',result);self.assertEqual(len(calls),1)
            self.assertEqual([event['phase'] for _,event in progress_events],['准备裁块']*3+['处理图片']*3)
            np.testing.assert_array_equal(np.asarray(Image.open(result['path'])),pixels);self.assertEqual(source.read_bytes(),source_bytes)

class JasnaIntegratedDetectionContracts(unittest.TestCase):
    def setUp(self):
        quiet=patch.object(worker,"emit");quiet.start();self.addCleanup(quiet.stop)

    def test_identity_ignores_gt_and_keeps_mode_and_refinement_distinct(self):
        p={"detectionMode":"detect","queryRefine":True,"imageRegions":[[1,2,3,4]]}
        value=worker.jasna_preprocess_identity(p)
        self.assertEqual(value,worker.jasna_preprocess_identity({**p,"imageRegions":[[999,999,1000,1000]]}))
        self.assertNotEqual(value,worker.jasna_preprocess_identity({**p,"queryRefine":False}))
        self.assertNotEqual(value,worker.jasna_preprocess_identity({**p,"detectionMode":"repair"}))
        with self.assertRaises(ValueError):worker.jasna_preprocess_settings({**p,"queryRefine":"true"})

    def test_fresh_windows_and_query_association_are_used(self):
        root=Path(__file__).resolve().parents[1];s=importlib.util.spec_from_file_location("live_rule",root/"scripts/jasna-query-refine.py")
        rule=importlib.util.module_from_spec(s);s.loader.exec_module(rule);automatic=rule.api;calls=[]
        class Detector:
            def detect(self,image):
                calls.append(image.size)
                if len(calls)==1:return ([{"box":[20,20,60,60],"score":.9,"class":1,"maskNonempty":True}],
                    [{"box":[200,200,230,230],"scores":[0,.1,0],"maxScore":.1,"query":77,"maskPixels":100,"selectedTop16":True}])
                if len(calls)==2:return [],[]
                return ([{"box":[113,113,143,143],"score":.8,"class":1,"maskNonempty":True},
                         {"box":[10,10,30,30],"score":.99,"class":1,"maskNonempty":True}],[])
        with patch.object(automatic,"automatic_windows",return_value=[{"rectangle":[100,100,356,356],"sources":["grid"]}]):
            report=worker.jasna_detect_fresh(Image.new("RGBA",(400,400),"white"),automatic,rule,Detector(),True,lambda _:None)
        self.assertEqual(calls,[(400,400),(256,256),(256,256)]);self.assertEqual(len(report["predictions"]),2)
        self.assertFalse(report["usesProvidedRegions"]);self.assertTrue(report["oldPredictionsPreserved"])
        self.assertEqual(report["rejectedConfirmations"][0]["reason"],"unrelated-to-candidate")

    def fixture(self,root,mode):
        original=np.full((32,32,4),40,np.uint8);original[:,:,3]=np.arange(32,dtype=np.uint8)[:,None]*8
        source=root/"in.png";Image.fromarray(original,"RGBA").save(source)
        p={"executable":sys.executable,"stateDirectory":str(root/"state"),"detectionMode":mode,"queryRefine":True,"imageRegions":[[999,999,1000,1000]]}
        entry={"id":"one","input":str(source),"output":str(root/"out.png"),"count":1,"profile":p}
        report={"baseline":[{"box":[8,8,14,14]}],"predictions":[{"box":[8,8,14,14]},{"box":[20,20,25,25]}],"queryRefine":True,"usesProvidedRegions":False}
        @contextlib.contextmanager
        def engine(_):yield None,None,None
        return entry,report,engine,original

    def test_preview_keeps_alpha_and_source_without_oracle_regions(self):
        with tempfile.TemporaryDirectory() as directory:
            e,r,engine,original=self.fixture(Path(directory),"detect");before=Path(e["input"]).read_bytes()
            with patch.object(worker,"jasna_detection_engine",side_effect=engine),patch.object(worker,"jasna_detect_fresh",return_value=r):result=worker.jasna_automatic_batch([e])["one"]
            self.assertTrue(result["detectionOnly"]);self.assertNotIn("repair",result);self.assertEqual(len(result["detected"]),2)
            np.testing.assert_array_equal(np.asarray(Image.open(result["path"]))[:,:,3],original[:,:,3]);self.assertEqual(Path(e["input"]).read_bytes(),before)

    def test_repair_keeps_prior_rgb_alpha_and_other_confirmed_region(self):
        with tempfile.TemporaryDirectory() as directory:
            e,r,engine,original=self.fixture(Path(directory),"repair");calls=[];first=None
            def native(entries,**kwargs):
                nonlocal first
                calls.append(entries);out={}
                for entry in entries:
                    image=Image.fromarray(original.copy(),"RGBA")
                    if len(calls)==1:
                        image.putpixel((9,9),(41,40,40,int(original[9,9,3])));image.paste((180,20,40,200),(20,20,25,25));first=np.asarray(image).copy()
                    else:image.paste((30,180,90,255),(0,0,32,32))
                    path=Path(entry["output"]);path.parent.mkdir(parents=True,exist_ok=True);image.save(path)
                    value={"path":str(path),"paths":[str(path)],"log":"native"};out[entry["id"]]=value
                    if kwargs.get("on_item"):kwargs["on_item"](entry["id"],value)
                return out
            with patch.object(worker,"jasna_detection_engine",side_effect=engine),patch.object(worker,"jasna_detect_fresh",return_value=r),patch.object(worker,"jasna_preprocess_batch_once",side_effect=native):result=worker.jasna_automatic_batch([e])["one"]
            after=np.asarray(Image.open(result["path"]));self.assertEqual(len(calls),2)
            np.testing.assert_array_equal(after[9,9,:3],first[9,9,:3]);np.testing.assert_array_equal(after[20:25,20:25,:3],first[20:25,20:25,:3])
            np.testing.assert_array_equal(after[:,:,3],original[:,:,3]);self.assertNotEqual(tuple(after[10,10,:3]),tuple(original[10,10,:3]))
            self.assertEqual(calls[1][0]["profile"]["imageRegions"],[[8,8,14,14]])

    def test_missing_embedded_modules_fail_visibly(self):
        with tempfile.TemporaryDirectory() as directory,patch.object(worker,"JASNA_DETECTION_SOURCES",{}):
            with self.assertRaisesRegex(ValueError,"模块"):
                with worker.jasna_detection_engine({"stateDirectory":directory}):pass

if __name__ == "__main__":
    if "--models" in sys.argv:
        import argparse
        parser = argparse.ArgumentParser()
        parser.add_argument("--models", action="store_true")
        parser.add_argument("--engine", choices=["aletheia","deepcreampy","hentai","codeformer","lada"])
        options = parser.parse_args()
        model_checks(options.engine)
    else: unittest.main()
