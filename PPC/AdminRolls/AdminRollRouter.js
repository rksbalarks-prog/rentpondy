// routes/rolePermissions.js
const express = require('express');
const router = express.Router();
const { requireTop } = require('../utils/adminSecure'); // super admin only (16 Dec 2026)
const RolePermission = require('../AdminRolls/AdminRollModel');
const axios = require("axios");


// Get all role permissions
router.get('/get-role-permissions', async (req, res) => {
  try {
    const data = await RolePermission.find();
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: "Server error" });
  }
});


 



router.post("/send-message", async (req, res) => {
  try {
    const { to, message } = req.body;

    const response = await axios.post(
      "https://app.onemsg.io/api/create-message",
      new URLSearchParams({
        appkey: process.env.ONEMSG_APPKEY,
        authkey: process.env.ONEMSG_AUTHKEY,
        to,
        message
      }),
      {
        headers: {
          "Content-Type": "application/x-www-form-urlencoded"
        }
      }
    );

    res.json(response.data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// Update role permissions
router.post('/update-role-permissions', requireTop, async (req, res) => {
  const { role, viewedFiles } = req.body;

  if (!role || !Array.isArray(viewedFiles)) {
    return res.status(400).json({ error: "Invalid data" });
  }

  try {
    const result = await RolePermission.findOneAndUpdate(
      { role },
      { viewedFiles },
      { upsert: true, new: true }
    );
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: "Failed to update" });
  }
});

module.exports = router;
