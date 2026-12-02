import importlib.util
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("benchmark_hymt3_formal", Path(__file__).with_name("benchmark-hymt3-formal.py"))
bench = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bench)


class FormalPlan(unittest.TestCase):
    def test_single_sample_jobs_and_canonical_models(self):
        with tempfile.TemporaryDirectory(dir=bench.ROOT / "tmp") as directory:
            root = Path(directory)
            models = [root / "mt2.gguf", root / "mt3.gguf"]
            for model in models:
                model.write_bytes(b"GGUFfixture")
            plan = bench.manifest(SimpleNamespace(models=models, server=root / "llama.exe", port=18830,
                                                  desktop_source=root / "portable", frontend=root / "frontend"))
        self.assertEqual(plan["plannedSelectedSamples"], 26)
        self.assertEqual(len(plan["samples"]), 12)
        for arm, model in zip(plan["arms"], bench.MODEL_IDS):
            self.assertEqual(arm["model"], model)
            command = arm["serverCommand"]
            self.assertEqual(command[command.index("--alias") + 1], model)
            self.assertEqual(command[command.index("--parallel") + 1], "1")
            self.assertEqual(command[command.index("--ctx-size") + 1], "8192")
            self.assertTrue(all(len(task["samples"]) == 1 for task in arm["qualityPlans"]))
            self.assertNotIn("samples", arm["contextPlan"])

    def test_sampler_fixed_without_rewriting_messages(self):
        original = {"model": bench.MODEL_IDS[0], "messages": [{"role": "user", "content": "请保留原文背景"}],
                    "temperature": .7, "seed": 23}
        fixed = bench.forwarded_request(original, bench.MODEL_IDS[0])
        self.assertEqual(fixed["messages"], original["messages"])
        self.assertEqual(original["temperature"], .7)
        self.assertEqual(fixed["temperature"], 0)
        self.assertEqual(fixed["seed"], 111)
        self.assertFalse(fixed["cache_prompt"])
        with self.assertRaises(ValueError):
            bench.forwarded_request(original, bench.MODEL_IDS[1])
        with self.assertRaises(ValueError):
            bench.forwarded_request({**original, "stream": True}, bench.MODEL_IDS[0])

    def test_context_fixture_only_selects_target_and_contains_neighbor_sources(self):
        with tempfile.TemporaryDirectory(dir=bench.ROOT / "tmp") as directory:
            desk = Path(directory)
            (desk / "rpg-mz/data").mkdir(parents=True)
            bootstrap = desk / "preview/versions/benchmark/bootstrap.js"
            bootstrap.parent.mkdir(parents=True)
            bootstrap.write_text("// existing bootstrap\n", encoding="utf-8")
            game = bench.seed_project(desk, bench.MODEL_IDS[1])
            saved = json.loads((game / "LLMChat-JSON/text-project.json").read_text(encoding="utf-8"))
            self.assertEqual([row["source"] for row in saved["entries"] if row["selected"]], [bench.CONTEXT_LINES[1]])
            self.assertTrue(saved["options"]["includeContext"])
            data = json.loads((game / "data/Map001.json").read_text(encoding="utf-8"))
            lines = [item["parameters"][0] for item in data["events"][1]["pages"][0]["list"] if item["code"] == 401]
            self.assertEqual(lines, list(bench.CONTEXT_LINES))
            self.assertTrue(bootstrap.read_text(encoding="utf-8").startswith("// existing bootstrap"))

    def test_background_proof_rejects_old_shape(self):
        content = "〖背景信息〗 当前场景 当前说话人 上文片段 下文片段 〖待翻译文本〗 正文"
        bench.check_background([{"role": "user", "content": content}])
        with self.assertRaises(ValueError):
            bench.check_background([{"role": "system", "content": "rules"}, {"role": "user", "content": "正文"}])
        with self.assertRaises(ValueError):
            bench.check_background([{"role": "user", "content": content.replace("上文片段", "")}])

    def test_model_processes_are_sequential_using_fake_processes(self):
        events = []
        current = {}

        class Process:
            def __init__(self, name):
                self.name = name

            def wait(self, timeout):
                events.append("closed " + self.name)

        def launch(command, *_args, **_kwargs):
            model = command[command.index("--alias") + 1]
            current["model"] = model
            events.append("started " + model)
            return Process(model)

        def setup(_args, desk):
            desk.mkdir()
            return Process("desktop"), desk / "control.json", desk / "rpg-mz"

        def request(_port, _method, path):
            value = [{"n_ctx": 8192}] if path == "/slots" else {"data": [{"id": current["model"]}]}
            return 200, "application/json", json.dumps(value).encode()

        def cli(desk, *_args):
            return {"projectState": "ready", "project": {"scope": str(desk / "rpg-mz") + ":text"}}

        def phase(_base, _compare, _desk, _scope, _proxy, _plan, label, *_args):
            output = _args[-1]
            if label == "quality-07":
                bench.write_json(output / "quality-07-items.json", [{"finalTranslation": r"获得\V[4]点！下一级还差2点。"}])
            return {"phase": label, "initialInputHash": "identical"}

        class Proxy:
            def __init__(self, *_args):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                pass

        base = {"MODEL_ID": "original", "desktop_setup": setup, "launch": launch, "request": request,
                "await_ready": lambda *_args: None, "cli": cli,
                "terminate": lambda process: events.append("terminated " + process.name)}
        # execute() temporarily changes the reused setup function's globals.
        with patch.dict(setup.__globals__, {"launch": launch, "MODEL_ID": "original"}):
            with tempfile.TemporaryDirectory(dir=bench.ROOT / "tmp") as directory:
                args = SimpleNamespace(out=Path(directory), port=18830, server=Path("llama.exe"),
                                       desktop_source=Path("portable"), frontend=Path("frontend"))
                arms = [{"name": str(index), "model": model, "serverCommand": ["llama", "--alias", model],
                         "qualityPlans": [bench.task_plan(model, source) for source in bench.SAMPLES],
                         "contextPlan": bench.task_plan(model)} for index, model in enumerate(bench.MODEL_IDS)]
                quality = {"SCORING_VERSION": "fixture", "dynamic_point_amount": lambda *_args: True}
                with patch.object(bench.runpy, "run_path", side_effect=[base, {}, quality]), patch.object(bench, "WireProxy", Proxy), patch.object(bench, "queue_job", phase):
                    bench.execute(args, {"arms": arms})
        first_stopped = events.index("terminated " + bench.MODEL_IDS[0])
        second_started = events.index("started " + bench.MODEL_IDS[1])
        self.assertLess(first_stopped, second_started)


if __name__ == "__main__":
    unittest.main()
