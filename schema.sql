-- ============================================================
-- 物业管理台账 · Cloudflare D1（SQLite）表结构
-- 由原 MySQL schema.sql 等价迁移：列名、类型语义保持一致
-- 金额 REAL / 布尔 INTEGER(0,1) / 日期时间 TEXT
-- ============================================================

CREATE TABLE IF NOT EXISTS properties (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type INTEGER NOT NULL DEFAULT 0,
  address TEXT,
  managementContact TEXT,
  utilityContact TEXT,
  note TEXT,
  createdAt TEXT
);

CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  propertyId INTEGER NOT NULL,
  name TEXT NOT NULL,
  area REAL,
  defaultRent REAL NOT NULL DEFAULT 0,
  note TEXT,
  isArchived INTEGER NOT NULL DEFAULT 0,
  createdAt TEXT
);
CREATE INDEX IF NOT EXISTS idx_rooms_property ON rooms(propertyId);

CREATE TABLE IF NOT EXISTS tenants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT,
  idCard TEXT,
  note TEXT,
  createdAt TEXT
);

CREATE TABLE IF NOT EXISTS leases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  roomId INTEGER NOT NULL,
  tenantId INTEGER NOT NULL,
  startDate TEXT NOT NULL,
  endDate TEXT,
  rentAmount REAL NOT NULL,
  houseDeposit REAL NOT NULL DEFAULT 0,
  utilityDeposit REAL NOT NULL DEFAULT 0,
  paymentDay INTEGER NOT NULL DEFAULT 1,
  paymentCycle INTEGER NOT NULL DEFAULT 0,
  escMode INTEGER NOT NULL DEFAULT 0,
  escValue REAL NOT NULL DEFAULT 0,
  note TEXT,
  status INTEGER NOT NULL DEFAULT 0,
  createdAt TEXT
);
CREATE INDEX IF NOT EXISTS idx_leases_room ON leases(roomId);
CREATE INDEX IF NOT EXISTS idx_leases_tenant ON leases(tenantId);

CREATE TABLE IF NOT EXISTS bills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  leaseId INTEGER NOT NULL,
  roomId INTEGER NOT NULL,
  tenantId INTEGER NOT NULL,
  periodStart TEXT NOT NULL,
  periodEnd TEXT NOT NULL,
  dueDate TEXT NOT NULL,
  rentAmount REAL NOT NULL DEFAULT 0,
  totalAmount REAL NOT NULL DEFAULT 0,
  paidAmount REAL NOT NULL DEFAULT 0,
  status INTEGER NOT NULL DEFAULT 0,
  paidAt TEXT,
  note TEXT,
  isManual INTEGER NOT NULL DEFAULT 0,
  createdAt TEXT
);
CREATE INDEX IF NOT EXISTS idx_bills_lease ON bills(leaseId);
CREATE INDEX IF NOT EXISTS idx_bills_room ON bills(roomId);

CREATE TABLE IF NOT EXISTS bill_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  billId INTEGER NOT NULL,
  name TEXT NOT NULL,
  amount REAL NOT NULL DEFAULT 0,
  remark TEXT
);
CREATE INDEX IF NOT EXISTS idx_items_bill ON bill_items(billId);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  billId INTEGER NOT NULL,
  amount REAL NOT NULL,
  paidAt TEXT NOT NULL,
  method INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  createdAt TEXT
);
CREATE INDEX IF NOT EXISTS idx_pays_bill ON payments(billId);

CREATE TABLE IF NOT EXISTS knowledge (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  content TEXT,
  category INTEGER NOT NULL DEFAULT 0,
  leaseId INTEGER,
  createdAt TEXT,
  updatedAt TEXT
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  userName TEXT NOT NULL UNIQUE,
  displayName TEXT NOT NULL DEFAULT '',
  isAdmin INTEGER NOT NULL DEFAULT 0,
  isActive INTEGER NOT NULL DEFAULT 1,
  passwordHash TEXT NOT NULL,
  features TEXT NOT NULL DEFAULT '',
  lastLoginAt TEXT,
  createdAt TEXT
);

CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- 登录失败限流（原 PHP 版存在 session 中，D1 版落库，跨实例生效）
CREATE TABLE IF NOT EXISTS login_fails (
  ip TEXT PRIMARY KEY,
  cnt INTEGER NOT NULL DEFAULT 0,
  first_at INTEGER NOT NULL
);