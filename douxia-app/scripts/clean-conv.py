import sqlite3
import os
import sys
from pathlib import Path


def _douxia_user_data_dir() -> Path:
    """Resolve DouXia's userData dir (mirrors the Electron app's getPath('userData')).
    The app pins userData to appData/douxia (see src/main/index.ts); appData per
    platform: %APPDATA% (win), ~/Library/Application Support (mac),
    $XDG_CONFIG_HOME fallback ~/.config (linux).

    Priority: DOUXIA_USER_DATA env override -> platform base + 'douxia'.
    Keeps the maintenance script aligned with where the app actually stores the DB.
    """
    env = os.environ.get("DOUXIA_USER_DATA")
    if env and env.strip():
        return Path(env.strip()).resolve()
    if sys.platform.startswith("win"):
        ap = os.environ.get("APPDATA")
        base = Path(ap.strip()) if (ap and ap.strip()) else Path.home() / "AppData" / "Roaming"
        return base / "douxia"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "douxia"
    xdg = (os.environ.get("XDG_CONFIG_HOME") or "").strip()
    base = Path(xdg) if (xdg and Path(xdg).is_absolute()) else Path.home() / ".config"
    return base / "douxia"


db_path = str(_douxia_user_data_dir() / "douxia.db")
if not Path(db_path).is_file():
    print(f"DB file NOT FOUND at {db_path}. Run the DouXia app at least once so the DB is created.", file=sys.stderr)
    sys.exit(1)
db = sqlite3.connect(db_path)

# Delete the 0-message conversation so it can be re-imported
db.execute("DELETE FROM messages WHERE conversation_id = '24eac441-d5e3-449d-afc7-db91995e4c15'")
db.execute("DELETE FROM conversations WHERE vendor_id = '38430519091633922'")
db.commit()
print('Deleted conversation record for re-import')
db.close()
