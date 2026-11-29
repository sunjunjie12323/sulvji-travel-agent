#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Web 回归门禁：一条命令跑完随本仓库发布的浏览器探针。

用法：
    python tools/gate.py --web       # 15 项，约 5 分钟（改业务代码必跑）
    python tools/gate.py --list-web  # 只列清单

设计要点：
- 每个判据只认它自己打印的标记（REGRESS 的 ERRORS [] / SMOKE PASS / ...），不解析细节，
  这样判据内部怎么改都不影响总闸。
- 输出一律 ASCII（部分控制台是 GBK，中文会乱码）。
- 任一判据失败则整体退出码 1。

前置：
    python tools/dev_demo.py                      # 先把服务跑在 127.0.0.1:4173
    cd tools && npm install                       # 探针依赖 playwright-core
    npx playwright-core install chromium          # 浏览器；或用 CHROMIUM_PATH 指向已有的 Chrome
"""
import argparse
import os
import re
import subprocess
import sys
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NODE = 'node'

# (名字, 脚本, PASS 标记正则)。标记全部实测得来：有些探针不打印 "PASS"
# （regress 认 ERRORS []，sweep 认 "ERROR": 0），照抄会永远 FAIL。
WEB_TESTS = [
    # 核心功能：手账、贴纸、翻页、相机、数据升级、账号同步
    ('regress',         'regress.cjs',         r'ERRORS\s*\[\s*\]'),
    ('flow',            'flow.cjs',            r'"fail":\s*\[\s*\]'),
    ('sweep',           'sweep.cjs',           r'"ERROR":\s*0'),
    ('click-smoke',     'click-smoke.cjs',     r'"bad":\s*0'),
    ('launch',          'launch-smoke.cjs',    r'SMOKE PASS'),
    ('motion',          'motion-regress.cjs',  r'MOTION-REGRESS PASS'),
    ('sheet',           'sheet-interaction.cjs', r'SHEET-INTERACTION PASS'),
    ('sheet-layout',    'sheet-layout.cjs',    r'SHEET-LAYOUT PASS'),
    ('room-stage',      'room-stage-regression.cjs', r'ROOM-STAGE REGRESSION PASS'),
    ('camera',          'camera-import.cjs',   r'CAMERA-IMPORT PASS'),
    ('camera-lifecycle', 'camera-lifecycle.cjs', r'CAMERA-LIFECYCLE PASS'),
    ('upgrade',         'web-upgrade.cjs',     r'WEB-UPGRADE PASS'),
    ('sync',            'sync-flow.cjs',       r'SYNC-FLOW PASS'),
    ('served-clean',    'served-clean.cjs',    r'SERVED-CLEAN PASS'),
    # AI 旅行智能体全链路（行前 / 行中 / 行后）：接口用替身，不依赖模型密钥
    ('ai-travel-agent', 'ai_travel_agent.cjs', r'AI-TRAVEL-AGENT PASS \d+/\d+'),
]


def _run(cmd, cwd=ROOT, timeout=900):
    t0 = time.time()
    try:
        p = subprocess.run(cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                           timeout=timeout)
        out = p.stdout.decode('utf-8', 'replace')
        return p.returncode, out, time.time() - t0
    except OSError as e:
        return 127, '[UNAVAILABLE] %s' % e, time.time() - t0
    except subprocess.TimeoutExpired as e:
        out = (e.stdout or b'').decode('utf-8', 'replace')
        return 124, out + '\n[TIMEOUT]', time.time() - t0


def _probe_server():
    try:
        with urllib.request.urlopen('http://127.0.0.1:4173/index.html', timeout=3) as r:
            return r.status == 200
    except Exception:
        return False


def gate(name, cmd, marker, cwd=ROOT, timeout=900, need_server=False):
    """marker: 正则；命中且退出码为 0 即 PASS。返回结果 dict。"""
    if need_server and not _probe_server():
        return {'name': name, 'ok': False, 'secs': 0.0,
                'detail': 'server down: run `python tools/dev_demo.py` first'}
    rc, out, secs = _run(cmd, cwd=cwd, timeout=timeout)
    hit = re.search(marker, out)
    ok = bool(hit) and rc == 0
    detail = hit.group(0) if hit else ''
    if not ok:
        # 抓最有信息的一行：FAIL / Error / error / 第一行
        lines = [l.strip() for l in out.splitlines() if l.strip()]
        bad = [l for l in lines if re.search(r'FAIL|Error|error|Cannot|undefined', l)]
        detail = (bad[0] if bad else (lines[-1] if lines else 'no output'))[:160]
        if rc == 124:
            detail = '[TIMEOUT] ' + detail
    return {'name': name, 'ok': ok, 'secs': secs, 'detail': detail}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--web', action='store_true', help='run the Web browser regressions')
    ap.add_argument('--list-web', action='store_true', help='list Web probe suites and exit')
    a = ap.parse_args()

    if a.list_web or not a.web:
        missing = [t for t in WEB_TESTS
                   if not os.path.exists(os.path.join(ROOT, 'tools', 'webprobe', t[1]))]
        print('Web probe suites: %d' % len(WEB_TESTS))
        for name, script, _marker in WEB_TESTS:
            print('  %-16s %s' % (name, script))
        if missing:
            print('MISSING: ' + ', '.join(t[1] for t in missing))
            return 1
        if not a.web:
            print('nothing to run: use --web')
        return 0

    results = []
    t0 = time.time()
    for name, script, marker in WEB_TESTS:
        result = gate(name, [NODE, os.path.join('tools', 'webprobe', script)],
                      marker, need_server=True, timeout=300)
        results.append(result)
        print('  %-5s %-16s %6.1fs  %s'
              % ('PASS' if result['ok'] else 'FAIL', name, result['secs'], result['detail']),
              flush=True)
    bad = [r for r in results if not r['ok']]
    print('-' * 68)
    print('WEB GATE %s %d/%d  %.1fs'
          % ('PASS' if not bad else 'FAIL', len(results) - len(bad), len(results),
             time.time() - t0))
    if bad:
        print('failed: ' + ', '.join(r['name'] for r in bad))
    return 0 if not bad else 1


if __name__ == '__main__':
    sys.exit(main())
