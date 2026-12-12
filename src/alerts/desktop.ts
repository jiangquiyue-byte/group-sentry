import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';

const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const argumentsPS = ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command'];

// 固定脚本从环境变量读取提示文字。扫码地址不进入命令行和日志。
export async function openBrowser(url: string) {
  if (process.platform !== 'win32') return false;
  return new Promise<boolean>(resolve => {
    const child = spawn(powershell, [...argumentsPS,
      "$ErrorActionPreference='Stop'; Start-Process -FilePath $env:GS_LOGIN_URL"
    ], { env: { ...process.env, GS_LOGIN_URL: url }, windowsHide: true, stdio: 'ignore', timeout: 10000 });
    child.once('error', () => resolve(false));
    child.once('exit', code => resolve(code === 0));
  });
}

export function desktop(title: string, log: (message: string) => void, seconds = 90) {
  let active: ChildProcess | undefined;
  function clear() {
    if (active?.exitCode === null && !active.killed) active.kill();
    active = undefined;
  }
  function show(text: string, recovered: boolean, reopen?: () => void) {
    clear();
    log(text);
    if (process.platform !== 'win32') return;
    const flags = 0x40000 | 0x10000 | (recovered ? 64 : 48) | (reopen ? 4 : 0);
    const child = spawn(powershell, [...argumentsPS,
      "$ErrorActionPreference='Stop'; $shell=New-Object -ComObject WScript.Shell; " +
      "$answer=$shell.Popup($env:GS_TEXT,[int]$env:GS_SECONDS,$env:GS_TITLE,[int]$env:GS_FLAGS); if($answer -eq 6){exit 6}"
    ], { windowsHide:true, stdio:'ignore', env: { ...process.env, GS_TEXT:text, GS_TITLE:title,
      GS_SECONDS:String(recovered ? Math.min(seconds, 12) : seconds), GS_FLAGS:String(flags) } });
    active = child;
    child.once('error', () => log('桌面提醒启动失败'));
    child.once('exit', code => {
      if (active !== child) return;
      active = undefined;
      if (code === 6 && reopen) reopen();
      else if (code !== 0) log('桌面提醒未能正常显示');
    });
  }
  return { show, clear };
}
