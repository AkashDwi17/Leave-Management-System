const pool = require('./db');
const bcrypt = require('bcryptjs');
require('dotenv').config();

async function run() {
  try {
    // create manager
    const managerPass = await bcrypt.hash('Manager@123', 10);
    const employeePass = await bcrypt.hash('Employee@123', 10);

    // insert manager if not exists
    try {
      const [m] = await pool.execute('INSERT INTO users (name, email, password, role) VALUES (?, ?, ?, ?)', ['Manager One', 'manager@example.com', managerPass, 'manager']);
      await pool.execute('INSERT INTO leave_balances (user_id) VALUES (?)', [m.insertId]);
      console.log('Manager created');
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') console.log('Manager already exists');
      else console.error(err);
    }

    // insert employee if not exists
    try {
      const [e] = await pool.execute('INSERT INTO users (name, email, password, role) VALUES (?, ?, ?, ?)', ['Employee One', 'employee@example.com', employeePass, 'employee']);
      await pool.execute('INSERT INTO leave_balances (user_id) VALUES (?)', [e.insertId]);
      console.log('Employee created');
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') console.log('Employee already exists');
      else console.error(err);
    }
  } catch (err) {
    console.error(err);
  } finally {
    process.exit();
  }
}

run();