CREATE TABLE IF NOT EXISTS storage_config_lock (
    id TINYINT UNSIGNED PRIMARY KEY
);
INSERT IGNORE INTO storage_config_lock (id) VALUES (1);

CREATE TABLE IF NOT EXISTS storage_catalog (
    code VARCHAR(20) PRIMARY KEY,
    description VARCHAR(255) NOT NULL,
    color CHAR(7) NOT NULL,
    waste_group VARCHAR(100) NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS storage_rules (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    description VARCHAR(1000) NOT NULL DEFAULT '',
    source_type ENUM('code','group','all') NOT NULL,
    source_value VARCHAR(100) NOT NULL DEFAULT '',
    target_type ENUM('code','group','all') NOT NULL,
    target_value VARCHAR(100) NOT NULL DEFAULT '',
    kind ENUM('same_cell','adjacent','stack','distance','group') NOT NULL,
    distance_cells DECIMAL(6,2) NULL,
    severity ENUM('block','warning') NOT NULL DEFAULT 'block',
    active BOOLEAN NOT NULL DEFAULT FALSE,
    version INT UNSIGNED NOT NULL DEFAULT 1,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS storage_rule_versions (
    rule_id INT UNSIGNED NOT NULL,
    version INT UNSIGNED NOT NULL,
    snapshot JSON NOT NULL,
    changed_by VARCHAR(255) NOT NULL,
    changed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (rule_id, version),
    FOREIGN KEY (rule_id) REFERENCES storage_rules(id)
);

CREATE TABLE IF NOT EXISTS storage_layout_events (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    map_id BIGINT UNSIGNED NOT NULL,
    action ENUM('add','edit','move','remove') NOT NULL,
    before_bag JSON NULL,
    after_bag JSON NULL,
    actor VARCHAR(255) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_storage_layout_events_map (map_id, id),
    FOREIGN KEY (map_id) REFERENCES maps(id) ON DELETE CASCADE
);
