const path = require('path');
const { spawn } = require('child_process');

const electronPath = path.join(__dirname, 'node_modules', 'electron', 'dist', 'electron.exe');
const appPath = __dirname;

console.log('Starting Electron from:', electronPath);
console.log('App path:', appPath);

const electronProcess = spawn(electronPath, [appPath], {
  stdio: 'inherit',
  cwd: appPath,
  env: { ...process.env, NODE_ENV: 'development' }
});

electronProcess.on('close', (code) => {
  console.log('Electron exited with code:', code);
});
