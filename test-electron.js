// Teste simples do Electron
console.log('Starting test...');

const electron = require('electron');
console.log('Electron loaded:', typeof electron);
console.log('Electron keys:', Object.keys(electron).slice(0, 10));

if (typeof electron === 'string') {
  console.log('ERROR: electron is a string, not an object!');
  console.log('Value:', electron);
  process.exit(1);
}

const { app, BrowserWindow } = electron;

console.log('App:', typeof app);
console.log('BrowserWindow:', typeof BrowserWindow);

app.whenReady().then(() => {
  console.log('App is ready!');
  
  const win = new BrowserWindow({
    width: 400,
    height: 300,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });
  
  win.loadURL('http://localhost:3001');
  
  console.log('Window created!');
});
