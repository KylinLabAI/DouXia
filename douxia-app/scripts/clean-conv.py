import sqlite3
import os
import sys
from pathlib import Path


def _douxia_user_data_dir() -> Path:
    """Resolve DouXia's userData dir (mirrors the Electron app's getPath('userData')).

    Priority: DOUXIA_USER_DATA env override -> %APPDATA%/douxia (win) /
    ~/Library/Application Support/douxia (mac) / $XDG_DATA_HOME/douxia (linux).
    Keeps the maintenance script aligned with where the app actually stores the DB.
    """
    env = os.environ.get("DOUXIA_USER_DATA")
    if env and env.strip():
        return Path(env.strip())
    if sys.platform.startswith("win"):
        base = os.environ.get("APPDATA", str(Path.home() / "AppData" / "Roaming"))
        return Path(base) / "douxia"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "douxia"
    xdg = os.environ.get("XDG_DATA_HOME")
    base = Path(xdg) if (xdg and xdg.strip()) else Path.home() / ".local" / "share"
    return base / "douxia"


db_path = str(_douxia_user_data_dir() / "douxia.db")
db = sqlite3.connect(db_path)

# Delete the 0-message conversation so it can be re-imported
db.execute("DELETE FROM messages WHERE conversation_id = '24eac441-d5e3-449d-afc7-db91995e4c15'")
db.execute("DELETE FROM conversations WHERE vendor_id = '38430519091633922'")
db.commit()
print('Deleted conversation record for re-import')
db.close()
