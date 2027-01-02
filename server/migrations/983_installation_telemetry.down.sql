DO $$
BEGIN
    LOCK TABLE installation_telemetry_state, installation_telemetry_receiver,
       installation_telemetry_heartbeat, installation_telemetry_retirement, installation_telemetry
       IN ACCESS EXCLUSIVE MODE NOWAIT;
    IF EXISTS (SELECT 1 FROM installation_telemetry_state) OR
       EXISTS (SELECT 1 FROM installation_telemetry_receiver) OR
       EXISTS (SELECT 1 FROM installation_telemetry_heartbeat) OR
       EXISTS (SELECT 1 FROM installation_telemetry_retirement) OR
       EXISTS (SELECT 1 FROM installation_telemetry) THEN
        RAISE EXCEPTION 'preserve recorded installation telemetry';
    END IF;
    DROP TABLE installation_telemetry;
    DROP TABLE installation_telemetry_retirement;
    DROP TABLE installation_telemetry_heartbeat;
    DROP TABLE installation_telemetry_receiver;
    DROP TABLE installation_telemetry_state;
END;
$$;
