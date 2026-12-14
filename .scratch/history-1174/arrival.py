import sqlite3, time
from pathlib import Path
path = Path(__file__).parent / 'appdata/Quay2/conversation-history.sqlite'
assert path.resolve().is_relative_to(Path(__file__).parent.resolve())
with sqlite3.connect(path) as db:
    cid = db.execute("SELECT id FROM conversations WHERE title='A2A test conversation'").fetchone()[0]
    now = int(time.time() * 1000)
    db.execute('INSERT INTO entries(conversation,source_key,at,speaker,participant,recipient,detail,content) VALUES(?,?,?,?,?,?,?,?)', (cid, f'live-{now}', now, 'Bob', 'bob', 'ada', 'Live test reply', 'A new isolated fixture reply'))
    db.execute('UPDATE settings SET revision=revision+1 WHERE id=1')
print('Inserted one isolated live fixture reply')
