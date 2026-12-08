"use strict";
const router = require("express").Router();
const c = require("../controllers/sheetImport.controller");

router.get("/status", c.status);
router.post("/sync", c.sync);
router.get("/items", c.items);
router.get("/sync-logs", c.syncLogs);
router.get("/sync-logs/:id", c.syncLogById);
router.get("/jobs", c.jobs);
router.post("/jobs/retry", c.retryJobs);
router.post("/push/:candidateId", c.pushStatus);
router.post("/confirm", c.confirm);
router.post("/unconfirm", c.unconfirm);
router.post("/queue/start", c.startQueue);
router.post("/queue/retry", c.retry);
router.post("/queue/cancel", c.cancel);

module.exports = router;
