-- Demo schema: enough shape (FKs, a duplicated email across tables, a
-- unique constraint, payment-card-shaped numbers) to exercise every part of
-- pgcloak: introspection, PII sampling, and deterministic cross-table masking.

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
    -- deliberately duplicates users.email so we can prove masking keeps
    -- the same fake value in both places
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

INSERT INTO users (email, first_name, last_name, phone, ssn, ip_address) VALUES
    ('alice.johnson@example.com', 'Alice', 'Johnson', '555-201-3344', '123-45-6789', '192.168.1.10'),
    ('bmartin@example.com', 'Bob', 'Martin', '555-201-9981', '234-56-7890', '192.168.1.11'),
    ('c.nguyen88@example.com', 'Chau', 'Nguyen', '555-201-2201', '345-67-8901', '192.168.1.12'),
    ('dpatel@example.com', 'Divya', 'Patel', '555-201-7765', '456-78-9012', '192.168.1.13'),
    ('e.osei@example.com', 'Emmanuel', 'Osei', '555-201-4432', '567-89-0123', '192.168.1.14');

INSERT INTO orders (user_id, customer_email, total) VALUES
    (1, 'alice.johnson@example.com', 129.99),
    (1, 'alice.johnson@example.com', 44.50),
    (2, 'bmartin@example.com', 899.00),
    (3, 'c.nguyen88@example.com', 15.25),
    (4, 'dpatel@example.com', 210.10),
    (5, 'e.osei@example.com', 62.40);

-- Synthetic but Luhn-valid card numbers (pass the same check the
-- detector uses; not real card numbers)
INSERT INTO payments (order_id, card_number, billing_address, amount) VALUES
    (1, '4530466893992655', '742 Evergreen Terrace, Springfield', 129.99),
    (2, '4531394050710703', '221B Baker Street, London', 44.50),
    (3, '4532141348568297', '350 Fifth Avenue, New York', 899.00),
    (4, '4533652780163313', '1600 Amphitheatre Pkwy, Mountain View', 15.25),
    (5, '4534408143874784', '10 Downing Street, London', 210.10),
    (6, '4535067049346948', '1 Infinite Loop, Cupertino', 62.40);
