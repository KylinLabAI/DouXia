// Check and fix vendor settings
const Database = require('better-sqlite3');
const path = require('path');

const dbPath = path.join(__dirname, 'data', 'doujia.db');
const db = new Database(dbPath);

// Check current vendor settings
const rows = db.prepare('SELECT key, value FROM settings WHERE key LIKE ?').all('vendor_enabled_%');
console.log('Current vendor settings:', JSON.stringify(rows, null, 2));

// Enable deepseek if it's disabled
const deepseekSetting = rows.find(r => r.key === 'vendor_enabled_deepseek');
if (deepseekSetting && deepseekSetting.value === 'false') {
  console.log('Enabling deepseek...');
  db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('true', 'vendor_enabled_deepseek');
  console.log('Deepseek enabled!');
} else if (!deepseekSetting) {
  console.log('Deepseek setting not found (should be enabled by default)');
} else {
  console.log('Deepseek is already enabled');
}

db.close();
