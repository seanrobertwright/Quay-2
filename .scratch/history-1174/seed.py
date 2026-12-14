import json, sqlite3, time
from pathlib import Path
root = Path(__file__).parent
project = root / 'project'
project.mkdir(exist_ok=True)
folder = str(project.resolve()).replace('\\', '/').lower()
db = sqlite3.connect(root / 'appdata/Quay2/conversation-history.sqlite')
now = int(time.time() * 1000)
cid = json.dumps(['a2a',folder,''], separators=(',', ':'))
db.execute('INSERT OR IGNORE INTO conversations(id,folder,title,source,notice,started,gap) VALUES(?,?,?,?,?,?,0)', (cid,folder,'A2A test conversation','a2a','Isolated test fixture. Earlier history is not imported.',now))
db.executemany('INSERT OR IGNORE INTO entries(conversation,source_key,at,speaker,participant,recipient,detail,content) VALUES(?,?,?,?,?,?,?,?)',
  [(cid,f'fixture-{i}',now-10000+i,'Ada' if i%2==0 else 'Bob','ada' if i%2==0 else 'bob','bob' if i%2==0 else 'ada','Broadcast delivery to Bob' if i%2==0 else f'Reply to fixture-{i-1}',f'Message {i+1}: isolated history fixture.\n<html> remains display text.') for i in range(10000)])
db.execute('UPDATE settings SET revision=revision+1 WHERE id=1')
db.commit()
print(json.dumps({'folder':str(project.resolve()),'id':cid,'entries':db.execute('SELECT count(*) FROM entries').fetchone()[0]}))
