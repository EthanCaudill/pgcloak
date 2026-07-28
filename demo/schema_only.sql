-- Same schema as seed.sql, no rows -- this is the empty clone that
-- `pgcloak mask --target ...` writes masked rows into.

CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    email VARCHAR(255) UNIQUE NOT NULL,
    first_name VARCHAR(100) NOT NULL,
    last_name VARCHAR(100) NOT NULL,
    phone VARCHAR(20),
    ssn VARCHAR(11),
    ip_address VARCHAR(45),
    created_at TIMESTAMP DEFAULT now()
);

CREATE TABLE orders (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id),
    customer_email VARCHAR(255) NOT NULL,
    total NUMERIC(10, 2) NOT NULL,
    created_at TIMESTAMP DEFAULT now()
);

CREATE TABLE payments (
    id SERIAL PRIMARY KEY,
    order_id INTEGER REFERENCES orders(id),
    card_number VARCHAR(19) NOT NULL,
    billing_address VARCHAR(255),
    amount NUMERIC(10, 2) NOT NULL
);
