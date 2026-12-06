// Imported first: the accounting tests read wall-clock hours (10:00 on a fixed zone), so they pin the install zone.
process.env.GRIFFIN_TZ = "Asia/Tehran";
