const express = require("express");
const pool = require("./db");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const cors = require("cors");
require("dotenv").config();

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static("public")); // Serve files from public/

const JWT_SECRET = process.env.JWT_SECRET || "secret";

// Utility: calculate days between dates (inclusive)
function daysBetweenInclusive(startDateStr, endDateStr) {
  const s = new Date(startDateStr);
  const e = new Date(endDateStr);
  const diffMs = e.setHours(0, 0, 0, 0) - s.setHours(0, 0, 0, 0);
  return Math.floor(diffMs / (1000 * 60 * 60 * 24)) + 1;
}

// Middleware: Authenticate user
async function authMiddleware(req, res, next) {
  const header = req.headers["authorization"];
  if (!header) return res.status(401).json({ message: "No token" });
  const token = header.split(" ")[1];
  if (!token) return res.status(401).json({ message: "No token" });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const [rows] = await pool.execute(
      "SELECT id, name, email, role FROM users WHERE id = ?",
      [decoded.id]
    );
    if (rows.length === 0)
      return res
        .status(401)
        .json({ message: "Invalid token - user not found" });
    req.user = rows[0];
    next();
  } catch (err) {
    console.error("auth error", err);
    return res.status(401).json({ message: "Invalid token" });
  }
}

// Middleware: Role guard
function roleGuard(requiredRole) {
  return function (req, res, next) {
    if (!req.user)
      return res.status(401).json({ message: "Not authenticated" });
    if (req.user.role !== requiredRole)
      return res.status(403).json({ message: "Forbidden: insufficient role" });
    next();
  };
}

// ==================== AUTH ROUTES ====================

// Login
app.post("/api/auth/login", async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password)
      return res.status(400).json({ message: "email and password required" });
    const [rows] = await pool.execute("SELECT * FROM users WHERE email = ?", [
      email,
    ]);
    if (rows.length === 0)
      return res.status(400).json({ message: "Invalid credentials" });
    const user = rows[0];
    const match = await bcrypt.compare(password, user.password);
    if (!match) return res.status(400).json({ message: "Invalid credentials" });
    const token = jwt.sign({ id: user.id }, JWT_SECRET, { expiresIn: "8h" });
    res.json({
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

// Register
app.post("/api/auth/register", async (req, res) => {
  try {
    const { name, email, password, role } = req.body;
    if (!name || !email || !password)
      return res
        .status(400)
        .json({ message: "name, email, password required" });
    const hashed = await bcrypt.hash(password, 10);
    const [result] = await pool.execute(
      "INSERT INTO users (name, email, password, role) VALUES (?, ?, ?, ?)",
      [name, email, hashed, role || "employee"]
    );
    await pool.execute("INSERT INTO leave_balances (user_id) VALUES (?)", [
      result.insertId,
    ]);
    res.json({ message: "User created", id: result.insertId });
  } catch (err) {
    console.error(err);
    if (err.code === "ER_DUP_ENTRY")
      return res.status(400).json({ message: "Email already exists" });
    res.status(500).json({ message: "Server error" });
  }
});

// ==================== LEAVE REQUESTS ====================

// Create leave request (employee)
app.post("/api/leaves", authMiddleware, async (req, res) => {
  try {
    const { leave_type, start_date, end_date, reason } = req.body;
    if (!leave_type || !start_date || !end_date)
      return res.status(400).json({ message: "Missing fields" });
    const days = daysBetweenInclusive(start_date, end_date);
    if (days <= 0) return res.status(400).json({ message: "Invalid dates" });

    const [balances] = await pool.execute(
      "SELECT vacation_days, sick_days FROM leave_balances WHERE user_id = ?",
      [req.user.id]
    );
    if (balances.length === 0)
      return res.status(500).json({ message: "No leave balance" });

    const bal = balances[0];
    if (leave_type.toLowerCase() === "vacation" && bal.vacation_days < days)
      return res.status(400).json({ message: "Insufficient vacation balance" });
    if (leave_type.toLowerCase() === "sick" && bal.sick_days < days)
      return res.status(400).json({ message: "Insufficient sick balance" });

    await pool.execute(
      "INSERT INTO leave_requests (user_id, leave_type, start_date, end_date, reason) VALUES (?, ?, ?, ?, ?)",
      [req.user.id, leave_type, start_date, end_date, reason || null]
    );

    res.json({ message: "Leave request submitted" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

// Get leave requests (manager sees all, employee sees own)
app.get("/api/leaves", authMiddleware, async (req, res) => {
  try {
    if (req.user.role === "manager") {
      const [rows] = await pool.execute(
        "SELECT lr.*, u.name as employee_name FROM leave_requests lr JOIN users u ON lr.user_id = u.id ORDER BY lr.created_at DESC"
      );
      return res.json(rows);
    }
    const [rows] = await pool.execute(
      "SELECT lr.*, u.name as employee_name FROM leave_requests lr JOIN users u ON lr.user_id = u.id WHERE lr.user_id = ? ORDER BY lr.created_at DESC",
      [req.user.id]
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

// Approve leave request (manager)
app.put(
  "/api/leaves/:id/approve",
  authMiddleware,
  roleGuard("manager"),
  async (req, res) => {
    try {
      const id = req.params.id;
      const { manager_comment } = req.body;

      const [rows] = await pool.execute(
        "SELECT * FROM leave_requests WHERE id = ?",
        [id]
      );
      if (rows.length === 0)
        return res.status(404).json({ message: "Not found" });

      const reqRow = rows[0];
      if (reqRow.status !== "pending")
        return res.status(400).json({ message: "Request already processed" });

      const days = daysBetweenInclusive(reqRow.start_date, reqRow.end_date);
      if (reqRow.leave_type.toLowerCase() === "vacation")
        await pool.execute(
          "UPDATE leave_balances SET vacation_days = vacation_days - ? WHERE user_id = ?",
          [days, reqRow.user_id]
        );
      if (reqRow.leave_type.toLowerCase() === "sick")
        await pool.execute(
          "UPDATE leave_balances SET sick_days = sick_days - ? WHERE user_id = ?",
          [days, reqRow.user_id]
        );

      await pool.execute(
        "UPDATE leave_requests SET status = ?, manager_id = ?, manager_comment = ? WHERE id = ?",
        ["approved", req.user.id, manager_comment || null, id]
      );
      res.json({ message: "Approved" });
    } catch (err) {
      console.error(err);
      res.status(500).json({ message: "Server error" });
    }
  }
);

// Reject leave request (manager)
app.put(
  "/api/leaves/:id/reject",
  authMiddleware,
  roleGuard("manager"),
  async (req, res) => {
    try {
      const id = req.params.id;
      const { manager_comment } = req.body;

      const [rows] = await pool.execute(
        "SELECT * FROM leave_requests WHERE id = ?",
        [id]
      );
      if (rows.length === 0)
        return res.status(404).json({ message: "Not found" });

      const reqRow = rows[0];
      if (reqRow.status !== "pending")
        return res.status(400).json({ message: "Request already processed" });

      await pool.execute(
        "UPDATE leave_requests SET status = ?, manager_id = ?, manager_comment = ? WHERE id = ?",
        ["rejected", req.user.id, manager_comment || null, id]
      );
      res.json({ message: "Rejected" });
    } catch (err) {
      console.error(err);
      res.status(500).json({ message: "Server error" });
    }
  }
);

// Approved leave events (for calendar)
app.get("/api/leaves/approved/events", authMiddleware, async (req, res) => {
  try {
    const [rows] = await pool.execute(
      "SELECT lr.id, lr.user_id, u.name as title, lr.start_date as start, lr.end_date as end FROM leave_requests lr JOIN users u ON lr.user_id = u.id WHERE lr.status = 'approved'"
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

// Current user profile
app.get("/api/users/me", authMiddleware, async (req, res) => {
  try {
    const [balances] = await pool.execute(
      "SELECT vacation_days, sick_days FROM leave_balances WHERE user_id = ?",
      [req.user.id]
    );
    res.json({
      user: req.user,
      balances: balances[0] || { vacation_days: 0, sick_days: 0 },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

// ==================== DEFAULT ROUTE ====================

app.get("/", (req, res) => {
  res.sendFile(__dirname + "/public/index.html");
});

// Start server
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log("Server running on port", PORT));
