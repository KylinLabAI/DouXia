import sqlite3
import os
import json

db_path = os.path.join(os.environ['APPDATA'], 'doujia', 'doujia.db')
db = sqlite3.connect(db_path)
db.row_factory = sqlite3.Row

rows = db.execute("""
  SELECT id, vendor_id, title, message_count, status, created_at, updated_at 
  FROM conversations 
  WHERE title LIKE '%出海%' OR title LIKE '%收费%' OR title LIKE '%回款%' OR title LIKE '%个人开发者%'
""").fetchall()

if rows:
    print("Found matching conversations:")
    for r in rows:
        print(json.dumps(dict(r), ensure_ascii=False, indent=2))
else:
    print("No match. Showing all conversations:")
    all_rows = db.execute("SELECT id, vendor_id, title, message_count FROM conversations ORDER BY updated_at DESC LIMIT 30").fetchall()
    for r in all_rows:
        print(f"  [{r['message_count']} msgs] {r['title']} (vid={r['vendor_id']})")

db.close()
