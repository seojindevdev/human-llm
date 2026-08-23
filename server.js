import express from 'express';
import cors from 'cors';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import sqlite3 from 'sqlite3';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Database setup
const dbPath = path.join(__dirname, 'database.sqlite');
const db = new sqlite3.Database(dbPath);

// State
let wordHistory = []; // Array of { id, word, ip, timestamp }
let lastIp = null;
const ipLastTimestamp = new Map(); // ip -> timestamp

// Initialize database tables and load existing state
db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS words (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      word TEXT NOT NULL,
      ip TEXT NOT NULL,
      timestamp INTEGER NOT NULL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS user_cooldowns (
      ip TEXT PRIMARY KEY,
      timestamp INTEGER NOT NULL
    )
  `);

  // Load words history
  db.all('SELECT id, word, ip, timestamp FROM words ORDER BY id ASC', [], (err, rows) => {
    if (err) {
      console.error('Error loading word history:', err);
      return;
    }
    wordHistory = rows || [];
    if (wordHistory.length > 0) {
      lastIp = wordHistory[wordHistory.length - 1].ip;
    }
  });

  // Load cooldowns
  db.all('SELECT ip, timestamp FROM user_cooldowns', [], (err, rows) => {
    if (err) {
      console.error('Error loading cooldowns:', err);
      return;
    }
    if (rows) {
      rows.forEach(row => {
        ipLastTimestamp.set(row.ip, row.timestamp);
      });
    }
  });
});

// Helper to get IP from ws request or http request
function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || '127.0.0.1';
}

// English word validation using dictionary API
async function isValidEnglishWord(word) {
  const cleaned = word.trim().toLowerCase();
  if (!/^[a-z]+$/i.test(cleaned)) {
    return false;
  }
  try {
    const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${cleaned}`);
    return res.status === 200;
  } catch (err) {
    // Fallback basic check if API fails
    return cleaned.length > 0;
  }
}

function getClientStatus(ip) {
  const now = Date.now();
  const lastTime = ipLastTimestamp.get(ip) || 0;
  const elapsed = now - lastTime;
  const cooldownRemaining = Math.max(0, Math.ceil((60000 - elapsed) / 1000));
  
  const isLastUser = lastIp === ip;
  const canSubmit = !isLastUser && cooldownRemaining === 0;

  return {
    ip,
    isLastUser,
    cooldownRemaining,
    canSubmit
  };
}

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const __staticDir = path.join(__dirname, 'dist');
app.use(express.static(__staticDir));

function broadcastState() {
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      const status = getClientStatus(client.clientIp);
      client.send(JSON.stringify({
        type: 'STATE_UPDATE',
        history: wordHistory,
        lastIp,
        status
      }));
    }
  });
}

wss.on('connection', (ws, req) => {
  const ip = getClientIp(req);
  ws.clientIp = ip;

  // Send initial state
  ws.send(JSON.stringify({
    type: 'INIT',
    history: wordHistory,
    lastIp,
    status: getClientStatus(ip)
  }));

  ws.on('message', async (message) => {
    try {
      const data = JSON.parse(message.toString());
      if (data.type === 'ADD_WORD') {
        const inputWord = (data.word || '').trim();
        const now = Date.now();
        const lastTime = ipLastTimestamp.get(ip) || 0;
        const elapsed = now - lastTime;

        // 1. Check alternating turn condition
        if (lastIp === ip) {
          ws.send(JSON.stringify({
            type: 'ERROR',
            message: '자신이 입력한 후에는 다른 유저가 단어를 입력해야 합니다.'
          }));
          return;
        }

        // 2. Check 1-minute cooldown
        if (elapsed < 60000) {
          const remainingSec = Math.ceil((60000 - elapsed) / 1000);
          ws.send(JSON.stringify({
            type: 'ERROR',
            message: `1분 쿨타임이 지나지 않았습니다. (${remainingSec}초 남음)`
          }));
          return;
        }

        // 3. Single English word format check
        if (!inputWord || inputWord.includes(' ') || !/^[a-zA-Z]+$/.test(inputWord)) {
          ws.send(JSON.stringify({
            type: 'ERROR',
            message: '공백 없이 알파벳으로 구성된 단어 1개만 입력해야 합니다.'
          }));
          return;
        }

        // 4. Validate word existence via dictionary API
        const valid = await isValidEnglishWord(inputWord);
        if (!valid) {
          ws.send(JSON.stringify({
            type: 'ERROR',
            message: `'${inputWord}'은(는) 유효한 영어 단어가 아닙니다.`
          }));
          return;
        }

        // Save word to SQLite DB
        db.run(
          'INSERT INTO words (word, ip, timestamp) VALUES (?, ?, ?)',
          [inputWord, ip, now],
          function (err) {
            if (err) {
              console.error('Error inserting word into DB:', err);
            } else {
              const newEntry = {
                id: this.lastID,
                word: inputWord,
                ip,
                timestamp: now
              };
              wordHistory.push(newEntry);
              lastIp = ip;
              ipLastTimestamp.set(ip, now);

              // Save / update cooldown in SQLite DB
              db.run(
                'INSERT INTO user_cooldowns (ip, timestamp) VALUES (?, ?) ON CONFLICT(ip) DO UPDATE SET timestamp = ?',
                [ip, now, now],
                (err2) => {
                  if (err2) {
                    console.error('Error updating cooldown in DB:', err2);
                  }
                }
              );

              // Broadcast to everyone
              broadcastState();
            }
          }
        );
      }
  } catch (err) {
      console.error('Error handling message:', err);
      ws.send(JSON.stringify({
        type: 'ERROR',
        message: '서버 오류가 발생했습니다.'
      }));
    }
  });
});

// Periodic ticker so clients' cooldown counts update in real time
setInterval(() => {
  broadcastState();
}, 1000);

app.get('/api/status', (req, res) => {
  const ip = getClientIp(req);
  res.json({
    history: wordHistory,
    status: getClientStatus(ip)
  });
});

// SPA Fallback for routes
app.use((req, res) => {
  res.sendFile(path.join(__dirname, 'dist', 'index.html'));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
