-- Daily Project Activity Digest — delivery log.
-- One row per attempted send (cron run or manual trigger), so admins can
-- see whether yesterday's 8pm email actually went out, to whom, and with
-- how much content, without digging through server console logs.
IF OBJECT_ID('dbo.pm_daily_digest_log', 'U') IS NULL
CREATE TABLE dbo.pm_daily_digest_log (
    id             int IDENTITY(1,1) NOT NULL,
    run_date       date NOT NULL,                 -- the IST calendar date this digest covers ("today")
    recipient      nvarchar(320) NOT NULL,
    status         varchar(20) NOT NULL,           -- 'sent' | 'failed'
    project_count  int NOT NULL DEFAULT 0,         -- projects with at least one reported change
    task_count     int NOT NULL DEFAULT 0,         -- tasks reported across all projects
    error_message  nvarchar(MAX) NULL,
    sent_at        datetimeoffset DEFAULT sysdatetimeoffset() NOT NULL,
    CONSTRAINT PK_pm_daily_digest_log PRIMARY KEY (id)
);
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_pm_daily_digest_log_status')
ALTER TABLE dbo.pm_daily_digest_log WITH NOCHECK ADD CONSTRAINT CK_pm_daily_digest_log_status
    CHECK (status IN ('sent','failed'));

-- One log row per calendar day — a manual re-run the same day replaces it
-- rather than piling up duplicates.
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UQ_pm_daily_digest_log_run_date')
CREATE UNIQUE INDEX UQ_pm_daily_digest_log_run_date ON dbo.pm_daily_digest_log(run_date);
