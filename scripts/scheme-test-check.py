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
            self.assertEqual(value["authorization"], "已激活（由官方验证）")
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
            with self.assertRaisesRegex(ValueError,"已存在"):
                worker.process_jasna(profile)

    def test_video_paid_models_stay_in_official_program(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory)/"input.mp4";source.write_bytes(b"fixture")
            def official(command,cwd):
                Path(command[command.index("--output")+1]).write_bytes(b"result")
                return 0,"complete"
            with patch.object(worker,"run_jasna_command",side_effect=official) as process:
                worker.process_jasna({"input":str(source),"outputDirectory":str(Path(directory)/"out"),"executable":sys.executable,
                    "promptId":"abcdef12-1234-1234-1234-123456789abc","model":"ltx","secondary":"unet-4x","seed":99})
            command = process.call_args.args[0]
            self.assertEqual(command[command.index("--restoration-model-name")+1],"ltx")
            self.assertEqual(command[command.index("--secondary-restoration")+1],"unet-4x")
            self.assertEqual(command[command.index("--ltx-seed")+1],"99")
            self.assertNotIn("--sd15-steps",command)

    def test_process_logs_are_bounded(self):
        code, logs = worker.run_jasna_command([sys.executable,"-B","-c","print('x'*100000)"],Path(sys.executable).parent)
        self.assertEqual(code,0)
        self.assertLessEqual(len(logs.encode()),65536)
        self.assertTrue(logs.rstrip().endswith("x"))

    def test_missing_program_and_official_error_remain_visible(self):
        with tempfile.TemporaryDirectory() as directory:
            source=Path(directory)/"input.png";Image.new("RGB",(20,20)).save(source)
            profile={"input":str(source),"outputDirectory":str(Path(directory)/"out"),"executable":"","promptId":"job"}
            with self.assertRaisesRegex(ValueError,"官方 Jasna"):
                worker.process_jasna(profile)
            profile["executable"]=sys.executable
            with patch.object(worker,"run_jasna_command",return_value=(1,"License required")):
                with self.assertRaisesRegex(RuntimeError,"License required"):
                    worker.process_jasna(profile)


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
