"""飞猪 CLI 单文件包的定位：显式指定 > 仓库自带副本 > npm 安装的官方包。"""
import importlib
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for _path in (ROOT, ROOT / "web"):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))

try:
    ai_config = importlib.import_module("web.ai_config")
except ModuleNotFoundError:
    ai_config = importlib.import_module("ai_config")

_BUNDLES = (ai_config.DEFAULT_FLYAI_BUNDLE, ai_config.NPM_FLYAI_BUNDLE)


def _use_bundles(vendored, npm):
    ai_config.DEFAULT_FLYAI_BUNDLE, ai_config.NPM_FLYAI_BUNDLE = vendored, npm


def _restore_bundles():
    _use_bundles(*_BUNDLES)


def setup_function(_name):
    _restore_bundles()


def teardown_function(_name):
    _restore_bundles()


def test_explicit_bundle_wins(tmp_path):
    vendored = tmp_path / "vendored.cjs"
    vendored.write_text("x", encoding="utf-8")
    _use_bundles(vendored, tmp_path / "missing.cjs")
    assert ai_config._flyai_bundle({"FLYAI_BUNDLE": " /custom/flyai.cjs "}) == "/custom/flyai.cjs"


def test_vendored_copy_is_preferred(tmp_path):
    vendored = tmp_path / "tools" / "flyai-cli" / "dist" / "flyai-bundle.cjs"
    vendored.parent.mkdir(parents=True)
    vendored.write_text("x", encoding="utf-8")
    npm = tmp_path / "tools" / "node_modules" / "@fly-ai" / "flyai-cli" / "dist" / "flyai-bundle.cjs"
    npm.parent.mkdir(parents=True)
    npm.write_text("x", encoding="utf-8")
    _use_bundles(vendored, npm)
    assert ai_config._flyai_bundle({}) == str(vendored)
    assert ai_config.load_config({}).flyai_bundle == str(vendored)


def test_falls_back_to_npm_package_when_vendored_copy_is_absent(tmp_path):
    vendored = tmp_path / "tools" / "flyai-cli" / "dist" / "flyai-bundle.cjs"
    npm = tmp_path / "tools" / "node_modules" / "@fly-ai" / "flyai-cli" / "dist" / "flyai-bundle.cjs"
    npm.parent.mkdir(parents=True)
    npm.write_text("x", encoding="utf-8")
    _use_bundles(vendored, npm)
    assert ai_config._flyai_bundle({}) == str(npm)
    assert ai_config.load_config({}).flyai_bundle == str(npm)


def test_reports_vendored_path_when_nothing_exists(tmp_path):
    vendored = tmp_path / "missing" / "flyai-bundle.cjs"
    _use_bundles(vendored, tmp_path / "also-missing.cjs")
    assert ai_config._flyai_bundle({}) == str(vendored)


def test_real_checkout_resolves_an_existing_bundle():
    """在本仓库检出后，默认定位结果必须真实存在（自带副本或 npm 安装的官方包）。"""
    path = Path(ai_config.load_config({}).flyai_bundle)
    assert path.is_file(), path
