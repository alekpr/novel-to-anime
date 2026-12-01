import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const label = 'com.jevana.novel-to-anime-team-dev2';
const project = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const agents = join(homedir(), 'Library', 'LaunchAgents');
const plist = join(agents, `${label}.plist`);
const logs = join(project, 'data', 'logs');
const domain = `gui/${process.getuid?.()}`;
const target = `${domain}/${label}`;
const port = '3101';
const url = `http://localhost:${port}`;
const launchctl = '/bin/launchctl';
const plutil = '/usr/bin/plutil';

function loaded() {
  return spawnSync(launchctl, ['print', target], { stdio: 'ignore' }).status === 0;
}

function checkInstallation() {
  const source = execFileSync(plutil, ['-extract', 'WorkingDirectory', 'raw', '-o', '-', plist], { encoding: 'utf8' }).trim();
  if (source !== project && (!existsSync(source) || realpathSync(source) !== project)) {
    throw new Error(`บริการนี้ถูกตั้งไว้สำหรับโปรเจกต์ที่ ${source}`);
  }
}

function writeLaunchAgent() {
  mkdirSync(agents, { recursive: true });
  const config = {
    Label: label,
    ProgramArguments: [process.execPath, join(project, 'dist', 'server.js')],
    WorkingDirectory: project,
    EnvironmentVariables: {
      HOST: '127.0.0.1', PORT: port,
      PATH: `${dirname(process.execPath)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
    },
    RunAtLoad: true,
    KeepAlive: true,
    ThrottleInterval: 30,
    StandardOutPath: join(logs, 'launchd-3101.log'),
    StandardErrorPath: join(logs, 'launchd-3101-error.log'),
  };
  const contents = execFileSync(plutil, ['-convert', 'xml1', '-o', '-', '-'], { input: JSON.stringify(config) });
  writeFileSync(plist, contents, { flag: 'wx', mode: 0o644 });
}

async function waitForServer() {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
      if (response.ok && (await response.json()).status === 'ok') return;
    } catch {
      // launchd may still be waiting for MongoDB or starting Node.
    }
    await delay(500);
  }
  throw new Error(`แอปยังไม่พร้อมที่ ${url} กรุณาตรวจ MongoDB และ ${join(logs, 'launchd-3101-error.log')}`);
}

async function main(action) {
  if (process.platform !== 'darwin') throw new Error('คำสั่ง service:install, service:start และ service:stop ใช้บน macOS');
  if (!['install', 'start', 'stop'].includes(action)) throw new Error('ระบุ install, start หรือ stop');
  if (spawnSync(launchctl, ['print', domain], { stdio: 'ignore' }).status !== 0) {
    throw new Error('กรุณารันคำสั่งจากบัญชีที่ล็อกอินเข้า macOS');
  }

  const installed = existsSync(plist);
  if (installed) checkInstallation();
  const isLoaded = loaded();
  if (isLoaded && !installed) throw new Error(`พบบริการ ${label} แต่หาไฟล์ตั้งค่าไม่เจอ`);

  if (action === 'stop') {
    if (isLoaded) execFileSync(launchctl, ['bootout', target], { stdio: 'inherit' });
    console.log('บริการหยุดแล้ว และจะเริ่มอัตโนมัติเมื่อเข้าสู่ระบบ macOS ครั้งถัดไปหากติดตั้งไว้');
    return;
  }

  if (!isLoaded) {
    if (!['dist/server.js', 'web/dist/index.html'].every(file => existsSync(join(project, file)))) {
      execFileSync('npm', ['run', 'build'], { cwd: project, stdio: 'inherit' });
    }
    mkdirSync(logs, { recursive: true });
    if (!installed) writeLaunchAgent();
  }
  if (action === 'install' || !isLoaded) {
    execFileSync(launchctl, ['enable', target], { stdio: 'inherit' });
  }
  if (!isLoaded) {
    execFileSync(launchctl, ['bootstrap', domain, plist], { stdio: 'inherit' });
  }
  if (action === 'install') console.log('ตั้งให้บริการเริ่มอัตโนมัติเมื่อเข้าสู่ระบบ macOS แล้ว');
  await waitForServer();
  console.log(`บริการพร้อมใช้งานที่ ${url}`);
}

main(process.argv[2]).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
