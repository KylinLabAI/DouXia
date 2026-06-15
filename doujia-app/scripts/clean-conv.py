import sqlite3
import os

db_path = os.path.join(os.environ['APPDATA'], 'doujia', 'doujia.db')
db = sqlite3.connect(db_path)

# Delete the 0-message conversation so it can be re-imported
db.execute("DELETE FROM messages WHERE conversation_id = '24eac441-d5e3-449d-afc7-db91995e4c15'")
db.execute("DELETE FROM conversations WHERE vendor_id = '38430519091633922'")
db.commit()
print('Deleted conversation record for re-import')
db.close()
