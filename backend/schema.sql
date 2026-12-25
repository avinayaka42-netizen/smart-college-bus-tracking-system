CREATE DATABASE IF NOT EXISTS smart_bus_db;
USE smart_bus_db;

CREATE TABLE IF NOT EXISTS routes (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    route_name VARCHAR(150) NOT NULL,
    depot_name VARCHAR(150) NOT NULL,
    campus_name VARCHAR(150) NOT NULL,
    PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS users (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    name VARCHAR(150) NOT NULL,
    email VARCHAR(254) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role ENUM('student', 'driver', 'admin') NOT NULL,
    status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
    route_id INT UNSIGNED NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_users_email (email),
    KEY idx_users_status (status),
    CONSTRAINT fk_users_route
        FOREIGN KEY (route_id) REFERENCES routes (id)
        ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS fcm_tokens (
    id INT NOT NULL AUTO_INCREMENT,
    user_id INT UNSIGNED NOT NULL,
    token VARCHAR(512) NOT NULL,
    route_id INT UNSIGNED NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_user_token (user_id, token),
    KEY idx_fcm_tokens_route (route_id),
    CONSTRAINT fk_fcm_tokens_user
        FOREIGN KEY (user_id) REFERENCES users (id)
        ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS buses (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    bus_number VARCHAR(50) NOT NULL,
    capacity SMALLINT UNSIGNED NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'active',
    PRIMARY KEY (id),
    UNIQUE KEY uq_buses_bus_number (bus_number)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS route_stops (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    route_id INT UNSIGNED NOT NULL,
    stop_name VARCHAR(150) NOT NULL,
    stop_order SMALLINT UNSIGNED NOT NULL,
    latitude DECIMAL(10, 7) NOT NULL,
    longitude DECIMAL(10, 7) NOT NULL,
    planned_arrival_time TIME NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_route_stops_order (route_id, stop_order),
    CONSTRAINT fk_route_stops_route
        FOREIGN KEY (route_id) REFERENCES routes (id)
        ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS trips (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    bus_id INT UNSIGNED NOT NULL,
    route_id INT UNSIGNED NOT NULL,
    driver_id INT UNSIGNED NOT NULL,
    status ENUM('scheduled', 'active', 'completed') NOT NULL DEFAULT 'scheduled',
    started_at DATETIME NULL,
    reached_campus_at DATETIME NULL,
    delay_minutes INT NOT NULL DEFAULT 0,
    PRIMARY KEY (id),
    KEY idx_trips_route_status (route_id, status),
    CONSTRAINT fk_trips_bus
        FOREIGN KEY (bus_id) REFERENCES buses (id),
    CONSTRAINT fk_trips_route
        FOREIGN KEY (route_id) REFERENCES routes (id),
    CONSTRAINT fk_trips_driver
        FOREIGN KEY (driver_id) REFERENCES users (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS live_locations (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    trip_id INT UNSIGNED NOT NULL,
    latitude DECIMAL(10, 7) NOT NULL,
    longitude DECIMAL(10, 7) NOT NULL,
    speed_kmph DECIMAL(6, 2) NULL,
    recorded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_live_locations_trip_recorded (trip_id, recorded_at),
    CONSTRAINT fk_live_locations_trip
        FOREIGN KEY (trip_id) REFERENCES trips (id)
        ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS boarding_logs (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    trip_id INT UNSIGNED NOT NULL,
    student_id INT UNSIGNED NOT NULL,
    verified_by INT UNSIGNED NOT NULL,
    boarded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deboarded_at DATETIME NULL,
    stop_id INT UNSIGNED NULL,
    method ENUM('QR', 'manual') NOT NULL DEFAULT 'QR',
    PRIMARY KEY (id),
    UNIQUE KEY uniq_trip_student (trip_id, student_id),
    KEY idx_boarding_logs_student (student_id),
    KEY idx_boarding_logs_verified_by (verified_by),
    CONSTRAINT fk_boarding_logs_trip
        FOREIGN KEY (trip_id) REFERENCES trips (id)
        ON DELETE CASCADE,
    CONSTRAINT fk_boarding_logs_student
        FOREIGN KEY (student_id) REFERENCES users (id)
        ON DELETE CASCADE,
    CONSTRAINT fk_boarding_logs_verified_by
        FOREIGN KEY (verified_by) REFERENCES users (id)
        ON DELETE CASCADE,
    CONSTRAINT fk_boarding_logs_stop
        FOREIGN KEY (stop_id) REFERENCES route_stops (id)
        ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS notifications (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    route_id INT UNSIGNED NULL,
    user_id INT UNSIGNED NULL,
    title VARCHAR(200) NOT NULL,
    message TEXT NOT NULL,
    type VARCHAR(50) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_notifications_user_created (user_id, created_at),
    KEY idx_notifications_route_created (route_id, created_at),
    CONSTRAINT fk_notifications_route
        FOREIGN KEY (route_id) REFERENCES routes (id)
        ON DELETE SET NULL,
    CONSTRAINT fk_notifications_user
        FOREIGN KEY (user_id) REFERENCES users (id)
        ON DELETE SET NULL
) ENGINE=InnoDB;

INSERT INTO routes (route_name, depot_name, campus_name)
SELECT 'Ballari City Route', 'Ballari Depot', 'BITM Campus'
WHERE NOT EXISTS (
    SELECT 1 FROM routes WHERE route_name = 'Ballari City Route'
);

SET @ballari_route_id = (
    SELECT id FROM routes
    WHERE route_name = 'Ballari City Route'
    ORDER BY id
    LIMIT 1
);

INSERT INTO route_stops
    (route_id, stop_name, stop_order, latitude, longitude, planned_arrival_time)
SELECT @ballari_route_id, 'Ballari Old Bus Stand', 1, 15.1394, 76.9214, '08:00:00'
WHERE NOT EXISTS (
    SELECT 1 FROM route_stops
    WHERE route_id = @ballari_route_id AND stop_order = 1
);

INSERT INTO route_stops
    (route_id, stop_name, stop_order, latitude, longitude, planned_arrival_time)
SELECT @ballari_route_id, 'Royal Circle', 2, 15.1470, 76.9239, '08:15:00'
WHERE NOT EXISTS (
    SELECT 1 FROM route_stops
    WHERE route_id = @ballari_route_id AND stop_order = 2
);

INSERT INTO route_stops
    (route_id, stop_name, stop_order, latitude, longitude, planned_arrival_time)
SELECT @ballari_route_id, 'BITM Campus', 3, 15.1686, 76.8730, '08:35:00'
WHERE NOT EXISTS (
    SELECT 1 FROM route_stops
    WHERE route_id = @ballari_route_id AND stop_order = 3
);

INSERT INTO buses (bus_number, capacity, status)
VALUES ('BALLARI-01', 50, 'active')
ON DUPLICATE KEY UPDATE bus_number = VALUES(bus_number);
