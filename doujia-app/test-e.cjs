const e = require('electron');
console.log('type:', typeof e);
console.log('keys:', typeof e === 'object' ? Object.keys(e).slice(0, 10).join(',') : String(e).substring(0, 80));
if (typeof e === 'object' && e.app) {
  console.log('app.isPackaged:', e.app.isPackaged);
} else {
  console.log('app not found on electron object');
}
