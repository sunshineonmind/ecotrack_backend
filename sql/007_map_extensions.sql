SET @column_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='maps' AND COLUMN_NAME='grid_cols');
SET @sql = IF(@column_exists=0, 'ALTER TABLE maps ADD COLUMN grid_cols SMALLINT UNSIGNED NOT NULL DEFAULT 10', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @column_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='maps' AND COLUMN_NAME='grid_rows');
SET @sql = IF(@column_exists=0, 'ALTER TABLE maps ADD COLUMN grid_rows SMALLINT UNSIGNED NOT NULL DEFAULT 6', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @column_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='map_bags' AND COLUMN_NAME='size_class');
SET @sql = IF(@column_exists=0, 'ALTER TABLE map_bags ADD COLUMN size_class VARCHAR(16) NULL', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @column_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='map_bags' AND COLUMN_NAME='weight_kg');
SET @sql = IF(@column_exists=0, 'ALTER TABLE map_bags ADD COLUMN weight_kg DECIMAL(12,3) NULL', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @column_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='storage_catalog' AND COLUMN_NAME='name');
SET @sql = IF(@column_exists=0, 'ALTER TABLE storage_catalog ADD COLUMN name VARCHAR(150) NULL', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @column_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='storage_catalog' AND COLUMN_NAME='hazard');
SET @sql = IF(@column_exists=0, 'ALTER TABLE storage_catalog ADD COLUMN hazard VARCHAR(24) NOT NULL DEFAULT ''UNCLASSIFIED''', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @column_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='storage_catalog' AND COLUMN_NAME='disposal_days');
SET @sql = IF(@column_exists=0, 'ALTER TABLE storage_catalog ADD COLUMN disposal_days INT UNSIGNED NULL', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @column_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='storage_catalog' AND COLUMN_NAME='image_mime');
SET @sql = IF(@column_exists=0, 'ALTER TABLE storage_catalog ADD COLUMN image_mime VARCHAR(32) NULL', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @column_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='storage_catalog' AND COLUMN_NAME='image_bytes');
SET @sql = IF(@column_exists=0, 'ALTER TABLE storage_catalog ADD COLUMN image_bytes MEDIUMBLOB NULL', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;


CREATE TABLE IF NOT EXISTS storage_map_images (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  map_id BIGINT UNSIGNED NOT NULL,
  bag_code VARCHAR(100) NULL,
  mime VARCHAR(32) NOT NULL,
  image_bytes MEDIUMBLOB NOT NULL,
  description VARCHAR(500) NULL,
  created_by VARCHAR(255) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (map_id) REFERENCES maps(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS storage_map_snapshots (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  map_id BIGINT UNSIGNED NOT NULL,
  revision CHAR(64) NOT NULL,
  snapshot JSON NOT NULL,
  confirmed_by VARCHAR(255) NOT NULL,
  confirmed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (map_id) REFERENCES maps(id) ON DELETE CASCADE
);
