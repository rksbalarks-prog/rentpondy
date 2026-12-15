// Dedicated backend module for src/AddPropertyFormMarketing.jsx.
//
// Endpoints unique to that form (handled here):
//   POST /store-id-rent          → reserve the next sequential rentId
//   POST /update-rent-property   → save/update the marketing add-property submission
//
// The same form also calls two shared endpoints that are intentionally NOT
// duplicated here because they are generic services used by many forms:
//   GET  /fetch         → SendDataAdmin/DataRouter.js
//   POST /send-message  → messageRoutes.js
//
// This router must be mounted in server.js BEFORE AddRouter so it takes
// precedence over the duplicate handlers still living in AddRouter.js.

const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');

const router = express.Router();

const AddModel = require('../AddModel');
const NotificationUser = require('../Notification/NotificationDetailModel');
const { resolveBaseFromAddress, resolveBaseForSave } = require('../utils/baseFilter'); // city-base (PY/CH) tagging

// ─────────────────────────── Multer config ───────────────────────────
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const uploadDirectory = path.join(__dirname, '..', 'uploads');
    if (!fs.existsSync(uploadDirectory)) {
      fs.mkdirSync(uploadDirectory, { recursive: true });
    }
    cb(null, uploadDirectory);
  },
  filename: (req, file, cb) => {
    const { rentId } = req.body;
    if (!req.imageIndexMap) req.imageIndexMap = {};
    if (!req.imageIndexMap[file.fieldname]) {
      req.imageIndexMap[file.fieldname] = 1;
    } else {
      req.imageIndexMap[file.fieldname]++;
    }
    const index = req.imageIndexMap[file.fieldname];
    const ext = path.extname(file.originalname);
    // Every saved file needs a unique name. `index` restarts at 1 on each
    // request, so a plain rentId_<id>_photos_1 name made an edit that adds one
    // photo overwrite the property's existing photo #1 on disk — the saved
    // photos array then held that same path twice (new image shown twice, the
    // original lost) and the unchanged URL kept serving a stale cached image.
    // timestamp + random suffix fixes both.
    const unique = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const newName = `rentId_${rentId}_${file.fieldname}_${index}_${unique}${ext}`;
    cb(null, newName);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 3000 * 1024 * 1024 }, // 3 GB per file = nginx client_max_body_size (owner: no small video limit, 15 Dec 2026)
  // Phones (the Flutter app, some browsers) often send a real video/photo as
  // application/octet-stream or with no type at all, and the old rule
  // (image|video MIME AND a short extension list) refused them with
  // "Only image/video files allowed!" (owner, 15 Dec 2026). Now: a photos part
  // passes on an image MIME or an image extension, a video part on a video MIME
  // or a video extension, never an image as video or a video as photo.
  fileFilter: (req, file, cb) => {
    const mime = (file.mimetype || '').toLowerCase();
    const name = file.originalname || '';
    const IMAGE_EXT = /\.(jpe?g|png|gif|webp|heic|heif|bmp)$/i;
    const VIDEO_EXT = /\.(mp4|webm|ogg|ogv|mov|avi|mkv|m4v|3gp|3gpp|wmv|flv|mpeg|mpg|ts|mts)$/i;
    const generic = !mime || mime === 'application/octet-stream';
    let ok;
    if (file.fieldname === 'video') {
      ok = mime.startsWith('video/') || ((generic || !mime.startsWith('image/')) && VIDEO_EXT.test(name));
    } else {
      ok = (mime.startsWith('image/') && !mime.includes('svg')) || (generic && IMAGE_EXT.test(name));
    }
    if (ok) cb(null, true);
    else cb(new Error(file.fieldname === 'video'
      ? 'This file is not a video. Please choose a video file.'
      : 'This file is not a photo. Please choose a photo.'), false);
  },
}).fields([
  { name: 'video', maxCount: 5 },
  { name: 'photos', maxCount: 15 },
]);

// ─────────── POST /store-id-rent — reserve a sequential rentId ───────────
router.post('/store-id-rent', async (req, res) => {
  try {
    const latestProperty = await AddModel.findOne().sort({ rentId: -1 });
    const nextRentId = latestProperty ? latestProperty.rentId + 1 : 1001;

    const newUser = new AddModel({
      rentId: nextRentId,
      createdBy: 'Admin',
    });
    await newUser.save();

    res.status(201).json({
      message: 'Rent ID created and stored successfully!',
      rentId: nextRentId,
    });
  } catch (error) {
    res.status(500).json({ message: 'Error storing Rent ID.', error });
  }
});

// ─────────── POST /update-rent-property — save the form submission ───────────
router.post('/update-rent-property', (req, res) => {
  console.log('[marketing-router] /update-rent-property HIT');
  upload(req, res, async function (err) {
    if (err instanceof multer.MulterError) {
      return res.status(400).json({ message: 'Upload error', error: err.message });
    } else if (err) {
      return res.status(500).json({ message: 'Unexpected error', error: err.message });
    }

    const {
      rentId,
      phoneNumber,
      rentalAmount,
      rentType,
      rentalPropertyAddress,
      state,
      city,
      district,
      area,
      streetName,
      doorNumber,
      nagar,
      ownerName,
      email,
      alternatePhone,
      countryCode,
      alternateCountryCode,
      propertyMode,
      propertyType,
      bankLoan,
      negotiation,
      ownership,
      bedrooms,
      kitchen,
      kitchenType,
      balconies,
      floorNo,
      areaUnit,
      propertyApproved,
      propertyAge,
      postedBy,
      facing,
      wheelChairAvailable,
      furnished,
      lift,
      attachedBathrooms,
      western,
      numberOfFloors,
      carParking,
      bestTimeToCall,
      totalArea,
      length,
      breadth,
      description,
      pinCode,
      locationCoordinates,
      country,
      availableDate,
      familyMembers,
      foodHabit,
      jobType,
      petAllowed,
      securityDeposit,
      addedBy,
      callForRent,
    } = req.body;

    if (!rentId) {
      return res.status(400).json({ message: 'Rent ID is required.' });
    }

    try {
      const user = await AddModel.findOne({ rentId });
      if (!user) return res.status(404).json({ message: 'Property not found.' });

      const fieldsToUpdate = {
        phoneNumber, rentType, rentalAmount, rentalPropertyAddress, state, city, district, area,
        streetName, doorNumber, nagar, ownerName, email, alternatePhone, countryCode,
        alternateCountryCode, propertyMode, propertyType, bankLoan, negotiation, ownership,
        bedrooms, kitchen, kitchenType, balconies, floorNo, areaUnit, propertyApproved,
        propertyAge, postedBy, facing, furnished, lift,
        attachedBathrooms, western, numberOfFloors, carParking, bestTimeToCall, totalArea,
        length, breadth, description, pinCode, locationCoordinates,
        availableDate, familyMembers, foodHabit, jobType, petAllowed,
        securityDeposit, country, wheelChairAvailable,
      };

      for (const key in fieldsToUpdate) {
        if (fieldsToUpdate[key] !== undefined && fieldsToUpdate[key] !== '') {
          user[key] = fieldsToUpdate[key];
        }
      }

      // callForRent is a Boolean — explicit set (true / false / undefined→untouched)
      if (callForRent !== undefined) {
        user.callForRent = callForRent === true || callForRent === 'true';
      }

      // addedBy is set once on first save and preserved on later edits.
      if (addedBy && !user.addedBy) {
        user.addedBy = addedBy;
      }

      // Pre-approved compatibility: /properties/pre-approved-all-rent in AddRouter.js
      // requires these 15 fields to be non-empty for a property to appear in the
      // Pre-Approved list. Since this form allows partial submissions, fill any
      // blanks with a placeholder so the upload still passes that gate.
      // (rentId is set by /store-id-rent; rentalAmount has a schema default of 0.)
      const preApprovedPlaceholders = {
        phoneNumber: '-', propertyMode: '-', propertyType: '-', postedBy: '-',
        rentType: '-', floorNo: '-', bedrooms: '-', state: '-', city: '-',
        area: '-', areaUnit: '-', availableDate: '-',
        totalArea: 0,
      };
      for (const [field, placeholder] of Object.entries(preApprovedPlaceholders)) {
        const value = user[field];
        if (value === undefined || value === null || String(value).trim() === '') {
          user[field] = placeholder;
        }
      }

      // Video: take new uploads if present, else keep the existing video on edit.
      if (req.files && req.files['video'] && req.files['video'].length > 0) {
        user.video = req.files['video'].map(file => path.join('uploads', file.filename));
      } else if (typeof req.body.existingVideo === 'string' && req.body.existingVideo.trim() !== '') {
        user.video = [req.body.existingVideo.trim()];
      }

      // Photos: support reordering of existing photos and a unified new+existing order.
      const newPhotoPaths = (req.files && req.files['photos'])
        ? req.files['photos'].map(file => path.join('uploads', file.filename))
        : [];

      // Drop blanks and repeats — two identical paths render as the same
      // image twice and make the default (index 0) ambiguous.
      const dedupePhotos = (list) => {
        const seen = new Set();
        return list.filter((p) => {
          if (!p || seen.has(p)) return false;
          seen.add(p);
          return true;
        });
      };

      const parseJsonArray = (raw) => {
        if (raw === undefined || raw === null) return null;
        try {
          const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
          return Array.isArray(parsed) ? parsed : null;
        } catch (e) {
          return null;
        }
      };

      const photoOrder = parseJsonArray(req.body.photoOrder);
      const existingPhotosBody = parseJsonArray(req.body.existingPhotos);

      if (photoOrder) {
        // photoOrder entries are either an existing path string or '__NEW__'
        // which consumes one new upload in upload order.
        let newIdx = 0;
        user.photos = dedupePhotos(
          photoOrder
          .map((item) => {
            if (item === '__NEW__') {
              const next = newPhotoPaths[newIdx];
              newIdx += 1;
              return next;
            }
            return item;
          })
          .filter(Boolean)
        );
      } else if (existingPhotosBody) {
        user.photos = dedupePhotos([...existingPhotosBody, ...newPhotoPaths]);
      } else if (newPhotoPaths.length > 0) {
        user.photos = dedupePhotos(newPhotoPaths);
      }

      // Tag the city base (PY/CH). A PY- or CH-scoped admin forces their
      // own city; an ALL admin (or a user-facing call without scope) falls
      // back to address-based resolution.
      user.base = resolveBaseForSave(req.query && req.query.base, user);

      // Mandatory-field gating removed: every upload from the marketing form
      // is treated as complete so it lands directly in the pre-approved list.
      user.status = 'complete';

      await user.save();

      if ((user.propertyMode && user.propertyType) && (user.rentalAmount || user.price)) {
        try {
          await NotificationUser.create({
            recipientPhoneNumber: user.phoneNumber,
            senderPhoneNumber: user.phoneNumber,
            userPhoneNumber: user.phoneNumber,
            rentId: user.rentId,
            type: 'property-Add',
            message: `Your property (${user.rentId}) has been updated successfully.`,
            createdAt: new Date(),
          });
        } catch (notifErr) {
          console.error('Notification error:', notifErr.message);
        }
      }

      res.status(200).json({
        message: 'Property details updated successfully!',
        rentId: user.rentId,
        propertyStatus: user.status,
        user,
      });
    } catch (error) {
      console.error('Update error:', error.message);
      res.status(500).json({ message: 'Error updating property.', error: error.message });
    }
  });
});

// ─────────── POST /upload-property-video — admin property video, no size limit ───────────
// The admin Add/Edit property pages upload the video the moment it is picked
// (real progress bar), then send the returned path as `existingVideo` with the
// form, which /update-rent-property above already stores as user.video.
// Owner (7 Dec 2026): no size limit and no compression — the file is stored
// exactly as uploaded. nginx has a matching location with
// client_max_body_size 0 for this one path (the rest of /PPC/ keeps 3000M).
// Admin-only (signed admin token), so the open internet can't fill the disk.
const { requireAdmin } = require('../utils/adminAuth');

const VIDEO_EXT = /\.(mp4|webm|ogg|ogv|mov|avi|mkv|m4v|3gp|3gpp|wmv|flv|mpeg|mpg|ts|mts)$/i;
const MIME_EXT = {
  'video/mp4': '.mp4', 'video/webm': '.webm', 'video/ogg': '.ogg', 'video/quicktime': '.mov',
  'video/x-msvideo': '.avi', 'video/x-matroska': '.mkv', 'video/3gpp': '.3gp', 'video/x-m4v': '.m4v',
};

const videoOnlyUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const uploadDirectory = path.join(__dirname, '..', 'uploads');
      if (!fs.existsSync(uploadDirectory)) fs.mkdirSync(uploadDirectory, { recursive: true });
      cb(null, uploadDirectory);
    },
    filename: (req, file, cb) => {
      const rid = String((req.body && req.body.rentId) || '').replace(/[^0-9]/g, '') || 'new';
      const own = path.extname(file.originalname || '').toLowerCase();
      const ext = VIDEO_EXT.test(own) ? own : (MIME_EXT[(file.mimetype || '').toLowerCase()] || '.mp4');
      const unique = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      cb(null, `rentId_${rid}_video_1_${unique}${ext}`);
    },
  }),
  limits: { files: 1, fields: 10 }, // no fileSize limit on purpose (owner)
  fileFilter: (req, file, cb) => {
    const mime = (file.mimetype || '').toLowerCase();
    const ok = mime.startsWith('video/') || (!mime.startsWith('image/') && VIDEO_EXT.test(file.originalname || ''));
    if (ok) cb(null, true);
    else cb(new Error('Only video files are allowed.'), false);
  },
}).single('video');

router.post('/upload-property-video', requireAdmin, (req, res) => {
  req.setTimeout(0); // big files: never cut the socket on our side
  videoOnlyUpload(req, res, (err) => {
    if (err) {
      console.error('[upload-property-video] rejected:', err.message);
      return res.status(400).json({ message: 'Video upload failed.', error: err.message });
    }
    if (!req.file) return res.status(400).json({ message: 'No video file received.' });
    const rel = path.join('uploads', req.file.filename);
    console.log(`[upload-property-video] ${rel} ${req.file.size} bytes by ${(req.admin && req.admin.name) || '?'}`);
    res.json({ message: 'Video uploaded.', path: rel, size: req.file.size });
  });
});

module.exports = router;
