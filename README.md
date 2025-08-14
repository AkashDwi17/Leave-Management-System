# Employee Leave Management System (Complete)

This package contains a full working Employee Leave Management System using Node.js + Express + MySQL with a simple static frontend.

## What's included
- backend/ (Express app, DB connection, seed script)
- public/ (frontend pages: login, employee, manager, calendar)
- schema.sql (database schema)
- .env.example (copy to .env and fill credentials)
- README (this file)

## Quick setup steps (after download)
1. Unzip the project folder.
2. Import DB schema:
   ```bash
   mysql -u root -p < schema.sql
   ```
3. Configure backend env:
   ```bash
   cd backend
   cp .env.example .env
   # edit .env and set DB_PASSWORD
   ```
4. Install dependencies and seed users:
   ```bash
   npm install
   node createUsers.js
   ```
5. Start server:
   ```bash
   node app.js
   ```
6. Open http://localhost:5000 in your browser.
   - Manager: manager@example.com / Manager@123
   - Employee: employee@example.com / Employee@123