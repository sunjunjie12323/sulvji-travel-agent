"""一键启动 AI 旅行智能体演示：静态服务(:4173) + FastAPI AI 服务(:4180)。

Ctrl+C 会一并结束两个子进程；任一子进程意外退出时也会收尾其余进程。
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
WEB_DIR = PROJECT_ROOT / "web"
AI_APP_TARGET = "web.ai_service:app"
DEFAULT_HOST = "127.0.0.1"
DEFAULT_WEB_PORT = 4173
DEFAULT_AI_PORT = 4180
REQUIRED_MODULES = ("fastapi", "uvicorn")
POLL_INTERVAL_SECONDS = 0.4
STARTUP_GRACE_SECONDS = 2.5
HEALTH_TIMEOUT_SECONDS = 20.0
SHUTDOWN_GRACE_SECONDS = 5.0
LOG_PREFIX = "[dev_demo]"


class DemoError(RuntimeError):
    """启动前置条件不满足。"""


def _log(message: str) -> None:
    print(f"{LOG_PREFIX} {message}", flush=True)


def _missing_modules() -> list[str]:
    return [name for name in REQUIRED_MODULES if importlib.util.find_spec(name) is None]


def _port_in_use(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.5)
        return sock.connect_ex((host, port)) == 0


def _port_bindable(host: str, port: int) -> bool:
    """端口能不能真的绑上：已被占用，或落进系统保留段（Windows 上常见，绑定时直接被拒）都算不行。"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        if os.name == "nt":
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            sock.bind((host, port))
        except OSError:
            return False
    return True


def _next_bindable(host: str, start: int, span: int = 300) -> int | None:
    """从 start 之后找一个能绑的端口。系统保留段常常一占就是 100 个连续端口，所以窗口要够宽。"""
    for port in range(start + 1, start + 1 + span):
        if _port_bindable(host, port):
            return port
    return None


def _resolve_child_env(host: str, web_port: int, ai_service_url: str) -> dict[str, str]:
    env = dict(os.environ)
    env["AI_SERVICE_URL"] = ai_service_url
    env["HOST"] = host
    env["PORT"] = str(web_port)
    return env


def _spawn(label: str, argv: list[str], env: dict[str, str]) -> subprocess.Popen:
    _log(f"启动 {label}: {' '.join(argv)}")
    return subprocess.Popen(argv, cwd=str(PROJECT_ROOT), env=env)


def _stop(processes: dict[str, subprocess.Popen]) -> None:
    for proc in processes.values():
        if proc.poll() is None:
            proc.terminate()
    deadline = time.monotonic() + SHUTDOWN_GRACE_SECONDS
    for proc in processes.values():
        try:
            proc.wait(timeout=max(0.05, deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


def _death(processes: dict[str, subprocess.Popen]) -> tuple[str, int] | None:
    for label, proc in processes.items():
        code = proc.poll()
        if code is not None:
            return label, code
    return None


def _wait_startup(processes: dict[str, subprocess.Popen]) -> None:
    deadline = time.monotonic() + STARTUP_GRACE_SECONDS
    while time.monotonic() < deadline:
        death = _death(processes)
        if death is not None:
            label, code = death
            raise DemoError(f"{label} 启动后立即退出（退出码 {code}），请查看上方日志")
        time.sleep(POLL_INTERVAL_SECONDS)


def _fetch_json(url: str) -> dict | None:
    try:
        with urllib.request.urlopen(url, timeout=3) as response:
            return json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, OSError, ValueError):
        return None


def _wait_health(url: str) -> dict | None:
    deadline = time.monotonic() + HEALTH_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        payload = _fetch_json(url)
        if payload is not None:
            return payload
        time.sleep(POLL_INTERVAL_SECONDS)
    return None


def _parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="启动旅行智能体演示：静态服务 + AI 服务")
    parser.add_argument("--host", default=os.environ.get("HOST", DEFAULT_HOST), help="静态服务监听地址")
    parser.add_argument(
        "--web-port", type=int, default=int(os.environ.get("PORT", DEFAULT_WEB_PORT)), help="静态服务端口"
    )
    parser.add_argument(
        "--ai-port", type=int, default=int(os.environ.get("AI_PORT", DEFAULT_AI_PORT)), help="AI 服务端口"
    )
    return parser.parse_args(argv)


def run(args: argparse.Namespace) -> int:
    host = args.host
    ai_host = DEFAULT_HOST if host in ("0.0.0.0", "::") else host

    missing = _missing_modules()
    if missing:
        raise DemoError(
            "缺少 Python 依赖：" + "、".join(missing) + "；请先执行 python -m pip install fastapi uvicorn httpx"
        )
    ai_service_path = WEB_DIR / "ai_service.py"
    if not ai_service_path.is_file():
        raise DemoError(f"找不到 {ai_service_path}，请确认 AI 服务代码已就位")
    for label, port in (("静态服务", args.web_port), ("AI 服务", args.ai_port)):
        if _port_in_use(ai_host, port):
            raise DemoError(f"{label}端口 {port} 已被占用，请结束占用进程或改用其他端口")
    ai_port = args.ai_port
    if not _port_bindable(ai_host, ai_port):
        # 端口没人监听却绑不上：多半是落进了系统保留段（如 Windows 重启后 Hyper-V/WSL 占走 4177–4276）。
        # AI 服务端口只在本机内部使用，自动往后找；静态端口是探针与文档约定的入口，不擅自改。
        fallback = _next_bindable(ai_host, ai_port)
        if fallback is None:
            raise DemoError(f"AI 服务端口 {ai_port} 被系统保留，且 {ai_port + 1}–{ai_port + 300} 都不可用，请用 --ai-port 指定")
        _log(f"AI 服务端口 {ai_port} 没人占用但系统不允许绑定，改用 {fallback}（也可用 --ai-port 指定）")
        ai_port = fallback
    if not _port_bindable(ai_host, args.web_port):
        raise DemoError(f"静态服务端口 {args.web_port} 被系统保留，请用 --web-port 指定其他端口")

    _log("环境变量：模型密钥按 DASHSCOPE_API_KEY / ARK_KEY / MOMA_API_KEY 自动识别（也可用 AI_PROVIDER 指定）；其余见 docs/AI-TRAVEL-AGENT.md")
    env = _resolve_child_env(host, args.web_port, f"http://{ai_host}:{ai_port}")
    processes: dict[str, subprocess.Popen] = {}
    try:
        processes["AI 服务"] = _spawn(
            "AI 服务",
            [
                sys.executable,
                "-m",
                "uvicorn",
                AI_APP_TARGET,
                "--host",
                ai_host,
                "--port",
                str(ai_port),
            ],
            env,
        )
        processes["静态服务"] = _spawn("静态服务", [sys.executable, str(WEB_DIR / "server.py")], env)
        _wait_startup(processes)

        _log(f"演示地址：http://{ai_host}:{args.web_port}")
        health = _wait_health(f"http://{ai_host}:{args.web_port}/api/ai/health")
        if health is None:
            _log("/api/ai/health 暂未响应，服务可能仍在启动；按 Ctrl+C 结束演示")
        else:
            _log(
                "AI 服务就绪：provider=%s configured=%s flyai=%s vision=%s text=%s"
                % (health.get("provider"), health.get("configured"), health.get("flyai"),
                   health.get("visionModel"), health.get("textModel"))
            )
            if not health.get("configured"):
                _log("未配置模型密钥：听讲解返回 503 ai_not_configured，目的地探索仍可用")

        while True:
            time.sleep(POLL_INTERVAL_SECONDS)
            death = _death(processes)
            if death is not None:
                label, code = death
                _log(f"{label} 已退出（退出码 {code}），正在结束其余进程")
                return 1
    finally:
        _stop(processes)
        _log("演示已停止")


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(sys.argv[1:] if argv is None else argv)
    try:
        return run(args)
    except DemoError as error:
        _log(f"启动失败：{error}")
        return 1
    except KeyboardInterrupt:
        _log("收到 Ctrl+C")
        return 0


if __name__ == "__main__":
    sys.exit(main())