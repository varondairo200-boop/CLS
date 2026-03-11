const express = require('express')
const WebSocket = require('ws')
const https = require('https')
const fs = require('fs')
const mysql = require('mysql2/promise')
const bcrypt = require('bcryptjs')
require('dotenv').config()

const app = express()
const PORT = process.env.PORT || 3000

// Middleware
app.use(express.static(__dirname))
app.use(express.json())

// Security headers for media API access
app.use((req, res, next) => {
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self)')
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
  next()
})

// MySQL connection pool
const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || 'root',
  database: process.env.DB_NAME || 'cls_monitor',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
})

// Helper to acquire and release a pooled connection
async function withConn(handler) {
  const conn = await pool.getConnection()
  try {
    return await handler(conn)
  } finally {
    conn.release()
  }
}

// Initialize database schema (run once)
// Creates required tables, adds missing columns, and seeds demo accounts
async function initDB() {
  try {
    const initPool = mysql.createPool({
      host: process.env.DB_HOST || 'localhost',
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD || 'root',
      waitForConnections: true,
      connectionLimit: 1,
      queueLimit: 0
    })
    
    const initConn = await initPool.getConnection()
    try {
      await initConn.execute(`CREATE DATABASE IF NOT EXISTS ${process.env.DB_NAME || 'cls_monitor'}`)
      console.log(`Database ${process.env.DB_NAME || 'cls_monitor'} ready`)
    } finally {
      initConn.release()
      initPool.end()
    }
    
    const conn = await pool.getConnection()
    try {
      await conn.execute(`
        CREATE TABLE IF NOT EXISTS users (
          id INT AUTO_INCREMENT PRIMARY KEY,
          username VARCHAR(255) UNIQUE NOT NULL,
          password VARCHAR(255) NOT NULL,
          role ENUM('teacher', 'student') NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `)
      
      await conn.execute(`
        CREATE TABLE IF NOT EXISTS sessions (
          id INT AUTO_INCREMENT PRIMARY KEY,
          user_id INT NOT NULL,
          session_id VARCHAR(255) UNIQUE NOT NULL,
          login_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          logout_time TIMESTAMP NULL DEFAULT NULL,
          device_id VARCHAR(255) NULL,
          device_brand VARCHAR(255) NULL,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
      `)
      
      await conn.execute(`
        CREATE TABLE IF NOT EXISTS device_assignments (
          id INT AUTO_INCREMENT PRIMARY KEY,
          hostname VARCHAR(255) UNIQUE NOT NULL,
          assigned_name VARCHAR(255) NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        )
      `)
      
      try {
        await conn.execute(`ALTER TABLE sessions ADD COLUMN logout_time TIMESTAMP NULL DEFAULT NULL`)
      } catch (err) {
        if (err.code !== 'ER_DUP_FIELDNAME') throw err
      }
      try {
        await conn.execute(`ALTER TABLE sessions ADD COLUMN device_id VARCHAR(255) NULL`)
      } catch (err) {
        if (err.code !== 'ER_DUP_FIELDNAME') throw err
      }
      try {
        await conn.execute(`ALTER TABLE sessions ADD COLUMN device_brand VARCHAR(255) NULL`)
      } catch (err) {
        if (err.code !== 'ER_DUP_FIELDNAME') throw err
      }
      
      console.log('Database schema initialized')

      const demoAccounts = [
        { username: 'teacher1', password: 'teacher123', role: 'teacher' },
        { username: 'teacher2', password: 'teacher123', role: 'teacher' },
        { username: 'student1', password: 'student123', role: 'student' },
        { username: 'student2', password: 'student123', role: 'student' }
      ]

      for (const account of demoAccounts) {
        try {
          const hashedPassword = await bcrypt.hash(account.password, 10)
          await conn.execute(
            'INSERT INTO users (username, password, role) VALUES (?, ?, ?)',
            [account.username, hashedPassword, account.role]
          )
        } catch (err) {
          if (err.code !== 'ER_DUP_ENTRY') {
            throw err
          }
        }
      }
      console.log('Demo accounts ready')
    } finally {
      conn.release()
    }
  } catch (err) {
    console.error('DB init error:', err.message)
  }
}

initDB()

const httpsOptions = {
  cert: fs.readFileSync('cert.pem'),
  key: fs.readFileSync('key.pem')
}
const server = https.createServer(httpsOptions, app)
const wss = new WebSocket.Server({ server })

app.post('/api/register', async (req, res) => {
  const { username, password, role } = req.body
  if (!username || !password || !role) return res.status(400).json({ error: 'Missing fields' })
  try {
    const hashedPassword = await bcrypt.hash(password, 10)
    await withConn(c => c.execute('INSERT INTO users (username, password, role) VALUES (?, ?, ?)', [username, hashedPassword, role]))
    res.json({ success: true, message: 'Registration successful' })
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') res.status(400).json({ error: 'Username already exists' })
    else res.status(500).json({ error: err.message })
  }
})

app.post('/api/login', async (req, res) => {
  const { username, password } = req.body
  if (!username || !password) return res.status(400).json({ error: 'Missing fields' })
  try {
    const [rows] = await withConn(c => c.execute('SELECT id, username, password, role FROM users WHERE username = ?', [username]))
    if (rows.length === 0) return res.status(401).json({ error: 'Invalid credentials' })
    const user = rows[0]
    if (!await bcrypt.compare(password, user.password)) return res.status(401).json({ error: 'Invalid credentials' })
    const sessionId = 'sid-' + Math.random().toString(36).slice(2)
    const deviceId = req.body.deviceId || null
    const deviceBrand = req.body.deviceBrand || req.body.laptopBrand || null
    await withConn(c => c.execute('INSERT INTO sessions (user_id, session_id, device_id, device_brand) VALUES (?, ?, ?, ?)', [user.id, sessionId, deviceId, deviceBrand]))
    res.json({ success: true, sessionId, username: user.username, role: user.role })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.post('/api/logout', async (req, res) => {
  const { sessionId } = req.body
  if (!sessionId) return res.status(400).json({ error: 'Missing sessionId' })
  try {
    await withConn(c => c.execute('UPDATE sessions SET logout_time = NOW() WHERE session_id = ?', [sessionId]))
    res.json({ success: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// Claim a laptop number/brand for a student session
app.post('/api/claim-laptop', async (req, res) => {
  const { clientId, sessionId, laptopNumber, laptopBrand } = req.body || {}

  if (!sessionId) {
    return res.status(400).json({ error: 'Missing sessionId' })
  }
  if (!laptopNumber || !laptopBrand) {
    return res.status(400).json({ error: 'Missing laptop number or brand' })
  }

  try {
    // Persist laptop info on the current session (used by logs and exports)
    await withConn(c =>
      c.execute(
        'UPDATE sessions SET device_id = ?, device_brand = ? WHERE session_id = ?',
        [String(laptopNumber), laptopBrand, sessionId]
      )
    )

    // Update in-memory device list so teachers immediately see the claimed laptop
    let updated = false
    devices.forEach((d, key) => {
      if (d.sessionId === sessionId || d.clientId === clientId) {
        devices.set(key, {
          ...d,
          laptopNumber: String(laptopNumber),
          laptopBrand
        })
        updated = true
      }
    })
    if (updated) {
      broadcastDeviceList()
    }

    res.json({ success: true, message: 'Laptop claimed' })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.get('/api/users', async (req, res) => {
  try {
    const [rows] = await withConn(c => c.execute(`
      SELECT users.id, users.username, users.role, users.created_at,
             sessions.login_time, sessions.logout_time, sessions.device_id, sessions.device_brand
      FROM users
      LEFT JOIN (
        SELECT user_id, login_time, logout_time, device_id, device_brand
        FROM sessions
        WHERE (user_id, login_time) IN (
          SELECT user_id, MAX(login_time)
          FROM sessions
          GROUP BY user_id
        )
      ) sessions ON users.id = sessions.user_id
      ORDER BY users.role DESC, users.username ASC
    `))
    res.json({ success: true, users: rows })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.get('/api/logs', async (req, res) => {
  try {
    const [rows] = await withConn(c => c.execute(`
      SELECT users.username, sessions.login_time, sessions.logout_time, sessions.device_id AS laptop_number, sessions.device_brand AS laptop_brand
      FROM sessions
      JOIN users ON sessions.user_id = users.id
      WHERE users.role = 'student'
      ORDER BY sessions.login_time DESC
      LIMIT 100
    `))
    res.json({ success: true, logs: rows })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.post('/api/clear-logs', async (req, res) => {
  try {
    await withConn(c => c.execute(`DELETE sessions FROM sessions JOIN users ON sessions.user_id = users.id WHERE users.role = 'student'`))
    res.json({ success: true, message: 'Activity logs cleared' })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.get('/api/export-logs', async (req, res) => {
  try {
    const [rows] = await withConn(c => c.execute(`
      SELECT users.username, sessions.login_time, sessions.logout_time, sessions.device_id AS laptop_number, sessions.device_brand AS laptop_brand
      FROM sessions
      JOIN users ON sessions.user_id = users.id
      WHERE users.role = 'student'
      ORDER BY sessions.login_time DESC
      LIMIT 1000
    `))

    let csv = 'Username,Laptop Number,Laptop Brand,Login Time,Logout Time,Duration\n'
    rows.forEach(log => {
      const loginTime = log.login_time ? new Date(log.login_time).toLocaleString() : ''
      const logoutTime = log.logout_time ? new Date(log.logout_time).toLocaleString() : ''
      const duration = log.login_time && log.logout_time
        ? (() => {
            const start = new Date(log.login_time)
            const end = new Date(log.logout_time)
            const diffMs = end - start
            const diffMins = Math.floor(diffMs / 60000)
            if (diffMins < 60) return diffMins + ' min'
            const diffHours = Math.floor(diffMins / 60)
            const mins = diffMins % 60
            return diffHours + 'h ' + mins + 'm'
          })()
        : ''

      const username = String(log.username).replace(/"/g, '""')
      const laptopNumber = log.laptop_number ? String(log.laptop_number).replace(/"/g, '""') : ''
      const laptopBrand = log.laptop_brand ? String(log.laptop_brand).replace(/"/g, '""') : ''

      csv += `"${username}","${laptopNumber}","${laptopBrand}","${loginTime}","${logoutTime}","${duration}"\n`
    })

    res.setHeader('Content-Type', 'text/csv;charset=utf-8')
    res.setHeader('Content-Disposition', 'attachment;filename=activity-logs.csv')
    res.send(csv)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.get('/api/export-users', async (req, res) => {
  try {
    const [rows] = await withConn(c => c.execute(`
      SELECT users.id, users.username, users.role, users.created_at,
             sessions.login_time, sessions.logout_time, sessions.device_id, sessions.device_brand
      FROM users
      LEFT JOIN (
        SELECT user_id, login_time, logout_time, device_id, device_brand
        FROM sessions
        WHERE (user_id, login_time) IN (
          SELECT user_id, MAX(login_time)
          FROM sessions
          GROUP BY user_id
        )
      ) sessions ON users.id = sessions.user_id
      ORDER BY users.role DESC, users.username ASC
    `))

    let csv = 'Username,Role,Created At,Last Login,Last Logout,Last Device,Last Device Brand\n'
    rows.forEach(user => {
      const createdAt = user.created_at ? new Date(user.created_at).toLocaleString() : ''
      const loginTime = user.login_time ? new Date(user.login_time).toLocaleString() : ''
      const logoutTime = user.logout_time ? new Date(user.logout_time).toLocaleString() : ''
      const role = user.role === 'teacher' ? 'Teacher' : 'Student'

      const username = String(user.username).replace(/"/g, '""')
      const device = user.device_id ? String(user.device_id).replace(/"/g, '""') : ''
      const deviceBrand = user.device_brand ? String(user.device_brand).replace(/"/g, '""') : ''

      csv += `"${username}","${role}","${createdAt}","${loginTime}","${logoutTime}","${device}","${deviceBrand}"\n`
    })

    res.setHeader('Content-Type', 'text/csv;charset=utf-8')
    res.setHeader('Content-Disposition', 'attachment;filename=accounts.csv')
    res.send(csv)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.delete('/api/user', async (req, res) => {
  const { username, password } = req.body || {}
  if (!username || !password) return res.status(400).json({ error: 'Missing fields' })
  try {
    const [rows] = await withConn(c => c.execute('SELECT id, password FROM users WHERE username = ?', [username]))
    if (rows.length === 0) return res.status(404).json({ error: 'User not found' })
    const user = rows[0]
    const match = await bcrypt.compare(password, user.password)
    if (!match) return res.status(401).json({ error: 'Invalid credentials' })

    await withConn(c => c.execute('DELETE FROM users WHERE id = ?', [user.id]))
    res.json({ success: true, message: 'User deleted' })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

const clients = new Map()
const devices = new Map()
let clientCounter = 0

const broadcastDeviceList = () => {
  const deviceList = Array.from(devices.values()).filter(d => d.role === 'student')
  const msg = JSON.stringify({ type: 'device-list', devices: deviceList })
  clients.forEach((client) => {
    if (client.role === 'teacher' && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(msg)
    }
  })
}

wss.on('connection', (ws) => {
  const clientId = `client-${++clientCounter}`
  console.log(`[${clientId}] Connected. Total clients: ${clients.size + 1}`)

  let role = null
  let deviceId = null
  let username = null

  ws.on('message', async (data) => {
    try {
      const msg = JSON.parse(data)
      const { type, payload } = msg

      if (type === 'register-teacher') {
        role = 'teacher'
        username = payload?.username || 'Teacher'
        clients.set(clientId, { ws, role, clientId, username })
        ws.send(JSON.stringify({ type: 'registered', clientId, role: 'teacher' }))
        broadcastDeviceList()
      } else if (type === 'register-student') {
        role = 'student'
        username = payload?.username || 'Student'
        const sessionId = payload?.sessionId || null
        deviceId = `device-${clientCounter}`
        clients.set(clientId, { ws, role, clientId, username, deviceId, sessionId })
        devices.set(deviceId, { id: deviceId, name: username, role: 'student', clientId, sessionId, laptopBrand: 'Unclaimed', laptopNumber: null })
        ws.send(JSON.stringify({ type: 'registered', clientId, deviceId, role: 'student' }))
        broadcastDeviceList()
      } else if (type === 'offer') {
        const targetClient = Array.from(clients.values()).find(c => devices.get(msg.targetId)?.clientId === c.clientId)
        if (targetClient && targetClient.ws.readyState === WebSocket.OPEN) {
          targetClient.ws.send(JSON.stringify({ type: 'offer', fromId: clientId, payload: msg.payload }))
        }
      } else if (type === 'answer') {
        const targetClient = clients.get(msg.targetId)
        if (targetClient && targetClient.ws.readyState === WebSocket.OPEN) {
          targetClient.ws.send(JSON.stringify({ type: 'answer', fromId: deviceId || clientId, payload: msg.payload }))
        } else {
          clients.forEach((client) => {
            if (client.role === 'teacher' && client.ws.readyState === WebSocket.OPEN) {
              client.ws.send(JSON.stringify({ type: 'answer', fromId: deviceId || clientId, payload: msg.payload }))
            }
          })
        }
      } else if (type === 'answer-reject') {
        const targetClient = clients.get(msg.targetId)
        if (targetClient && targetClient.ws.readyState === WebSocket.OPEN) {
          targetClient.ws.send(JSON.stringify({ type: 'answer-reject', fromId: deviceId || clientId }))
          targetClient.ws.send(JSON.stringify({ type: 'direct-message', payload: { text: `${username} denied your request`, from: username || clientId } }))
        }
      } else if (type === 'ice-candidate') {
        let targetClient = clients.get(msg.targetId)
        if (!targetClient) {
          const device = devices.get(msg.targetId)
          if (device) targetClient = clients.get(device.clientId)
        }
        if (targetClient && targetClient.ws.readyState === WebSocket.OPEN) {
          targetClient.ws.send(JSON.stringify({ type: 'ice-candidate', fromId: deviceId || clientId, payload: msg.payload }))
        }
      } else if (type === 'broadcast') {
        const text = payload?.text
        if (!text) return
        devices.forEach(d => {
          const c = clients.get(d.clientId)
          if (c && c.ws.readyState === WebSocket.OPEN) {
            c.ws.send(JSON.stringify({ type: 'broadcast', payload: { text, from: username || clientId } }))
          }
        })
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'broadcast-sent' }))
      } else if (type === 'direct-message') {
        const { targetId, text } = msg
        if (!targetId || !text) return
        const targetDevice = devices.get(targetId)
        if (targetDevice) {
          const c = clients.get(targetDevice.clientId)
          if (c && c.ws.readyState === WebSocket.OPEN) {
            c.ws.send(JSON.stringify({ type: 'direct-message', payload: { text, from: username || clientId } }))
            ws.send(JSON.stringify({ type: 'direct-sent', targetId }))
          }
        }
      }
    } catch (err) {
      console.error(`[${clientId}] Error processing message:`, err.message)
    }
  })

  ws.on('close', () => {
    const client = clients.get(clientId)
    const currentDeviceId = client?.deviceId || deviceId
    clients.delete(clientId)
    if (currentDeviceId) {
      devices.delete(currentDeviceId)
      broadcastDeviceList()
    }
    console.log(`[${clientId}] Disconnected. Total clients: ${clients.size}`)
  })

  ws.on('error', (err) => {
    console.error(`[${clientId}] WebSocket error:`, err.message)
  })
})

app.get('/', (req, res) => {
  res.sendFile(__dirname + '/login.html')
})

server.listen(PORT, '0.0.0.0', () => {
  const os = require('os')
  const interfaces = os.networkInterfaces()
  let localIP = 'localhost'
  
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        localIP = iface.address
        break
      }
    }
  }
  
  console.log(`\nCLS Monitor Server running on https://localhost:${PORT}`)
  console.log(`Local Network: https://${localIP}:${PORT}`)
  console.log(`WebSocket signaling ready at wss://${localIP}:${PORT}`)
  console.log(`Access from this machine: https://localhost:${PORT}`)
  console.log(`Access from other machines: https://${localIP}:${PORT}`)
  console.log(`Note: Accept the certificate warning in your browser (self-signed cert for private network)\n`)
})
