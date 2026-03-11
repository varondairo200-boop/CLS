USE cls_monitor;
SELECT id, user_id, session_id, login_time, logout_time, device_id, device_brand
FROM sessions
ORDER BY login_time DESC LIMIT 50;