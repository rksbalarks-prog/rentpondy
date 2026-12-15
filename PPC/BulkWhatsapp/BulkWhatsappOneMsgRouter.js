const express = require("express");
const axios = require("axios");

const router = express.Router();

router.post("/bulk-message", async (req, res) => {
  try {
    const { to, message } = req.body;

    const response = await axios.post(
      "https://app.onemsg.io/api/create-message",
      new URLSearchParams({
        appkey: process.env.BULK_ONEMSG_APPKEY,
        authkey: process.env.BULK_ONEMSG_AUTHKEY,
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

module.exports = router;
