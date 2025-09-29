const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const http = require('http');
const socketIo = require('socket.io');
const multer = require('multer');
const sharp = require('sharp');
const path = require('path');
const fs = require('fs');
const { Storage } = require('@google-cloud/storage');
require('dotenv').config();

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
  cors: {
    origin: [
      process.env.FRONTEND_URL || "http://localhost:3000",
      "https://oasis-frontend-bay.vercel.app",
      "https://oasis-frontend-3dlci2w8c-rit-mukherjees-projects.vercel.app"
    ],
    methods: ["GET", "POST"]
  }
});

// Middleware
app.use(cors({
  origin: [
    process.env.FRONTEND_URL || "http://localhost:3000",
    "https://oasis-frontend-bay.vercel.app",
    "https://oasis-frontend-3dlci2w8c-rit-mukherjees-projects.vercel.app"
  ],
  credentials: true
}));
app.use(express.json());

// MongoDB connection
mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/oasis-gps', {
  useNewUrlParser: true,
  useUnifiedTopology: true,
});

// User Schema
const userSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true },
  email: { type: String, required: true, unique: true },
  password: { type: String, required: true },
  createdAt: { type: Date, default: Date.now }
});

// GPS Data Schema
const gpsDataSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  latitude: { type: Number, required: true },
  longitude: { type: Number, required: true },
  accuracy: { type: Number },
  timestamp: { type: Date, default: Date.now }
});

// Custom Marker Schema
const customMarkerSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  latitude: { type: Number, required: true },
  longitude: { type: Number, required: true },
  iconType: { type: String, required: true, enum: ['durga_icon', 'heart', 'like', 'restaurant'] },
  title: { type: String, required: true, maxlength: 100 },
  description: { type: String, maxlength: 500 },
  isPublic: { type: Boolean, default: true },
  timestamp: { type: Date, default: Date.now }
});

// Gallery Image Schema
const galleryImageSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  filename: { type: String, required: true },
  originalName: { type: String, required: true },
  filePath: { type: String }, // Keep for backward compatibility
  googleDriveFileId: { type: String }, // Google Drive file ID
  googleDriveUrl: { type: String }, // Direct download URL
  fileSize: { type: Number, required: true },
  compressedSize: { type: Number },
  mimeType: { type: String, required: true },
  title: { type: String, maxlength: 100 },
  likes: { type: Number, default: 0 },
  isCompressed: { type: Boolean, default: false },
  compressionRatio: { type: String },
  uploadIndex: { type: Number, required: true }, // 0-9 for gallery position
  timestamp: { type: Date, default: Date.now }
});

const User = mongoose.model('User', userSchema);
const GpsData = mongoose.model('GpsData', gpsDataSchema);
const CustomMarker = mongoose.model('CustomMarker', customMarkerSchema);
const GalleryImage = mongoose.model('GalleryImage', galleryImageSchema);

// JWT Secret
const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key';

// Google Cloud Storage Setup
const GOOGLE_CLOUD_STORAGE_BUCKET = process.env.GOOGLE_CLOUD_STORAGE_BUCKET;

// Initialize Google Cloud Storage
const initializeStorage = () => {
  const storage = new Storage({
    projectId: 'theta-byte-435221-p1',
    keyFilename: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    credentials: {
      client_email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      private_key: process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n')
    }
  });
  return storage;
};

// Google Cloud Storage helper functions
const uploadToCloudStorage = async (filePath, fileName, mimeType) => {
  try {
    const storage = initializeStorage();
    const bucket = storage.bucket(GOOGLE_CLOUD_STORAGE_BUCKET);
    
    const file = bucket.file(fileName);
    
    await file.save(fs.readFileSync(filePath), {
      metadata: {
        contentType: mimeType
      }
    });

    // With uniform bucket-level access, files are automatically public if bucket is public
    const publicUrl = `https://storage.googleapis.com/${GOOGLE_CLOUD_STORAGE_BUCKET}/${fileName}`;

    return {
      success: true,
      fileId: fileName,
      fileName: fileName,
      publicUrl: publicUrl
    };
  } catch (error) {
    console.error('Google Cloud Storage upload error:', error);
    return {
      success: false,
      error: error.message
    };
  }
};

const deleteFromCloudStorage = async (fileName) => {
  try {
    const storage = initializeStorage();
    const bucket = storage.bucket(GOOGLE_CLOUD_STORAGE_BUCKET);
    const file = bucket.file(fileName);
    
    await file.delete();
    return { success: true };
  } catch (error) {
    console.error('Google Cloud Storage delete error:', error);
    return { success: false, error: error.message };
  }
};

const generateCloudStorageUrl = (fileName) => {
  return `https://storage.googleapis.com/${GOOGLE_CLOUD_STORAGE_BUCKET}/${fileName}`;
};

// Image compression utility
const compressImage = async (inputPath, outputPath, maxSizeMB = 2) => {
  try {
    const maxSizeBytes = maxSizeMB * 1024 * 1024; // Convert MB to bytes
    
    // Get original file size
    const originalStats = fs.statSync(inputPath);
    const originalSize = originalStats.size;
    
    
    // If image is already under the limit, copy it as is
    if (originalSize <= maxSizeBytes) {
      fs.copyFileSync(inputPath, outputPath);
      return { success: true, compressed: false, originalSize, finalSize: originalSize };
    }
    
    // Start with high quality and reduce if needed
    let quality = 90;
    let finalSize = originalSize;
    let attempts = 0;
    const maxAttempts = 10;
    
    while (finalSize > maxSizeBytes && attempts < maxAttempts && quality > 10) {
      await sharp(inputPath)
        .jpeg({ quality })
        .png({ quality })
        .webp({ quality })
        .toFile(outputPath);
      
      const compressedStats = fs.statSync(outputPath);
      finalSize = compressedStats.size;
      
      
      if (finalSize > maxSizeBytes) {
        quality -= 10;
        attempts++;
      }
    }
    
    // If still too large, try reducing dimensions
    if (finalSize > maxSizeBytes && attempts < maxAttempts) {
      const metadata = await sharp(inputPath).metadata();
      let scale = 0.9;
      
      while (finalSize > maxSizeBytes && scale > 0.3 && attempts < maxAttempts) {
        const newWidth = Math.floor(metadata.width * scale);
        const newHeight = Math.floor(metadata.height * scale);
        
        await sharp(inputPath)
          .resize(newWidth, newHeight)
          .jpeg({ quality: 80 })
          .png({ quality: 80 })
          .webp({ quality: 80 })
          .toFile(outputPath);
        
        const compressedStats = fs.statSync(outputPath);
        finalSize = compressedStats.size;
        
        
        scale -= 0.1;
        attempts++;
      }
    }
    
    
    return { 
      success: true, 
      compressed: true, 
      originalSize, 
      finalSize,
      compressionRatio: ((originalSize - finalSize) / originalSize * 100).toFixed(1)
    };
    
  } catch (error) {
    console.error('Image compression error:', error);
    return { success: false, error: error.message };
  }
};

// Configure multer for file uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, 'uploads/');
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname));
  }
});

const upload = multer({
  storage: storage,
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB max upload size
  },
  fileFilter: (req, file, cb) => {
    // Check if file is an image
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Only image files are allowed!'), false);
    }
  }
});

// Authentication middleware
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ message: 'Access token required' });
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      return res.status(403).json({ message: 'Invalid token' });
    }
    req.user = user;
    next();
  });
};

// Serve uploaded images statically
app.use('/uploads', express.static('uploads'));

// Routes

// Gallery Image Upload Endpoints

// Upload single image
// Get all users for gallery selection
app.get('/api/users', authenticateToken, async (req, res) => {
  try {
    const users = await User.find({}, 'username _id').sort({ username: 1 });
    res.json(users);
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

app.post('/api/gallery/upload', authenticateToken, upload.single('image'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'No image file provided' });
    }

    const { uploadIndex, title, targetUserId } = req.body;
    const userId = targetUserId || req.user.userId; // Allow uploading to other users' galleries
    
    if (uploadIndex === undefined || uploadIndex < 0 || uploadIndex > 9) {
      return res.status(400).json({ message: 'Upload index must be between 0 and 9' });
    }

    const originalPath = req.file.path;
    const compressedPath = originalPath.replace(path.extname(originalPath), '_compressed' + path.extname(originalPath));
    
    
    // Compress image if needed
    const compressionResult = await compressImage(originalPath, compressedPath, 2);
    
    if (!compressionResult.success) {
      // Clean up original file
      fs.unlinkSync(originalPath);
      return res.status(500).json({ 
        message: 'Image compression failed', 
        error: compressionResult.error 
      });
    }

    // Use compressed file if compression was successful, otherwise use original
    const finalPath = compressionResult.compressed ? compressedPath : originalPath;
    const finalSize = compressionResult.compressed ? compressionResult.finalSize : req.file.size;
    
    // Upload to Google Cloud Storage
    const uniqueFileName = `oasis-gallery-${Date.now()}-${req.file.filename}`;
    const cloudUploadResult = await uploadToCloudStorage(finalPath, uniqueFileName, req.file.mimetype);
    
    if (!cloudUploadResult.success) {
      // Clean up files
      fs.unlinkSync(originalPath);
      if (compressionResult.compressed) {
        fs.unlinkSync(compressedPath);
      }
      return res.status(500).json({ 
        message: 'Google Cloud Storage upload failed', 
        error: cloudUploadResult.error 
      });
    }

    // Clean up local files after successful Cloud Storage upload
    fs.unlinkSync(originalPath);
    if (compressionResult.compressed) {
      fs.unlinkSync(compressedPath);
    }

    // Remove any existing image at this index for this user
    const existingImage = await GalleryImage.findOne({ 
      userId: req.user.userId, 
      uploadIndex: parseInt(uploadIndex) 
    });
    
    if (existingImage) {
      // Delete old file from Cloud Storage if it exists
      if (existingImage.googleDriveFileId) {
        await deleteFromCloudStorage(existingImage.googleDriveFileId);
      }
      
      // Delete old local file if it exists
      if (existingImage.filePath) {
        try {
          fs.unlinkSync(existingImage.filePath);
        } catch (error) {
        }
      }
      
      // Delete old database record
      await GalleryImage.findByIdAndDelete(existingImage._id);
    }

    // Generate Cloud Storage URL
    const cloudStorageUrl = generateCloudStorageUrl(cloudUploadResult.fileId);

    // Create new gallery image record
    const galleryImage = new GalleryImage({
      userId: req.user.userId,
      filename: uniqueFileName,
      originalName: req.file.originalname,
      googleDriveFileId: cloudUploadResult.fileId,
      googleDriveUrl: cloudStorageUrl,
      fileSize: req.file.size,
      compressedSize: compressionResult.compressed ? compressionResult.finalSize : null,
      mimeType: req.file.mimetype,
      title: title || req.file.originalname.split('.')[0],
      isCompressed: compressionResult.compressed,
      compressionRatio: compressionResult.compressionRatio || null,
      uploadIndex: parseInt(uploadIndex)
    });

    await galleryImage.save();

    res.status(201).json({
      message: 'Image uploaded successfully to Google Cloud Storage',
      image: {
        id: galleryImage._id,
        filename: galleryImage.filename,
        originalName: galleryImage.originalName,
        title: galleryImage.title,
        fileSize: galleryImage.fileSize,
        compressedSize: galleryImage.compressedSize,
        isCompressed: galleryImage.isCompressed,
        compressionRatio: galleryImage.compressionRatio,
        uploadIndex: galleryImage.uploadIndex,
        url: cloudStorageUrl,
        googleDriveFileId: galleryImage.googleDriveFileId,
        likes: galleryImage.likes,
        timestamp: galleryImage.timestamp
      }
    });

  } catch (error) {
    console.error('Upload error:', error);
    
    // Clean up uploaded file if it exists
    if (req.file && req.file.path) {
      try {
        fs.unlinkSync(req.file.path);
      } catch (cleanupError) {
      }
    }
    
    res.status(500).json({ 
      message: 'Upload failed', 
      error: error.message 
    });
  }
});

// Get all public gallery images (everyone can see everyone's photos)
app.get('/api/gallery', authenticateToken, async (req, res) => {
  try {
    const { userId } = req.query;
    
    // If specific userId is provided, get that user's images
    // Otherwise, get all public images from all users
    let query = {};
    if (userId) {
      query = { userId: userId };
    }

    const images = await GalleryImage.find(query)
      .populate('userId', 'username')
      .sort({ timestamp: -1 });

    const imagesWithUrls = images.map(image => ({
      id: image._id,
      filename: image.filename,
      originalName: image.originalName,
      title: image.title,
      fileSize: image.fileSize,
      compressedSize: image.compressedSize,
      isCompressed: image.isCompressed,
      compressionRatio: image.compressionRatio,
      uploadIndex: image.uploadIndex,
      url: image.googleDriveUrl || `/uploads/${image.filename}`, // Use Cloud Storage URL if available
      googleDriveFileId: image.googleDriveFileId,
      likes: image.likes,
      timestamp: image.timestamp,
      userId: image.userId._id,
      username: image.userId.username
    }));

    res.json(imagesWithUrls);
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Update image title
app.put('/api/gallery/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { title } = req.body;

    const image = await GalleryImage.findOne({ _id: id, userId: req.user.userId });
    if (!image) {
      return res.status(404).json({ message: 'Image not found or access denied' });
    }

    if (title !== undefined) {
      image.title = title;
    }

    await image.save();

    res.json({
      message: 'Image updated successfully',
      image: {
        id: image._id,
        title: image.title,
        uploadIndex: image.uploadIndex
      }
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Delete image
app.delete('/api/gallery/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;

    const image = await GalleryImage.findOne({ _id: id, userId: req.user.userId });
    if (!image) {
      return res.status(404).json({ message: 'Image not found or access denied' });
    }

    // Delete file from Cloud Storage if it exists
    if (image.googleDriveFileId) {
      const deleteResult = await deleteFromCloudStorage(image.googleDriveFileId);
      if (!deleteResult.success) {
      }
    }

    // Delete local file if it exists (for backward compatibility)
    if (image.filePath) {
      try {
        fs.unlinkSync(image.filePath);
      } catch (error) {
      }
    }

    // Delete from database
    await GalleryImage.findByIdAndDelete(id);

    res.json({ message: 'Image deleted successfully' });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Like/Unlike image
app.post('/api/gallery/:id/like', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;

    const image = await GalleryImage.findOne({ _id: id, userId: req.user.userId });
    if (!image) {
      return res.status(404).json({ message: 'Image not found or access denied' });
    }

    // For now, we'll just increment likes (in a real app, you'd track individual user likes)
    image.likes += 1;
    await image.save();

    res.json({
      message: 'Image liked successfully',
      likes: image.likes
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Register
app.post('/api/register', async (req, res) => {
  try {
    const { username, email, password } = req.body;

    // Check if user already exists
    const existingUser = await User.findOne({ $or: [{ email }, { username }] });
    if (existingUser) {
      return res.status(400).json({ message: 'User already exists' });
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(password, 10);

    // Create user
    const user = new User({
      username,
      email,
      password: hashedPassword
    });

    await user.save();

    // Generate JWT
    const token = jwt.sign(
      { userId: user._id, username: user.username },
      JWT_SECRET,
      { expiresIn: '24h' }
    );

    res.status(201).json({
      message: 'User created successfully',
      token,
      user: { id: user._id, username: user.username, email: user.email }
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Login
app.post('/api/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    // Find user
    const user = await User.findOne({ email });
    if (!user) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    // Check password
    const isValidPassword = await bcrypt.compare(password, user.password);
    if (!isValidPassword) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    // Generate JWT
    const token = jwt.sign(
      { userId: user._id, username: user.username },
      JWT_SECRET,
      { expiresIn: '24h' }
    );

    res.json({
      message: 'Login successful',
      token,
      user: { id: user._id, username: user.username, email: user.email }
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Get user profile
app.get('/api/profile', authenticateToken, async (req, res) => {
  try {
    const user = await User.findById(req.user.userId).select('-password');
    res.json(user);
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Store GPS data
app.post('/api/gps', authenticateToken, async (req, res) => {
  try {
    const { latitude, longitude, accuracy } = req.body;

    const gpsData = new GpsData({
      userId: req.user.userId,
      latitude,
      longitude,
      accuracy
    });

    await gpsData.save();

    // Emit to all connected clients
    io.emit('locationUpdate', {
      userId: req.user.userId,
      username: req.user.username,
      latitude,
      longitude,
      accuracy,
      timestamp: gpsData.timestamp
    });

    res.status(201).json({ message: 'GPS data stored successfully' });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Get user's GPS history
app.get('/api/gps/history', authenticateToken, async (req, res) => {
  try {
    const { limit = 100 } = req.query;
    const gpsHistory = await GpsData.find({ userId: req.user.userId })
      .sort({ timestamp: -1 })
      .limit(parseInt(limit));

    res.json(gpsHistory);
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Custom Marker API Endpoints

// Create a new marker
app.post('/api/markers', authenticateToken, async (req, res) => {
  try {
    const { latitude, longitude, iconType, title, description, isPublic } = req.body;

    // Validate required fields
    if (!latitude || !longitude || !iconType || !title) {
      return res.status(400).json({ message: 'Missing required fields: latitude, longitude, iconType, title' });
    }

    // Validate iconType
    const validIconTypes = ['durga_icon', 'heart', 'like', 'restaurant'];
    if (!validIconTypes.includes(iconType)) {
      return res.status(400).json({ message: 'Invalid iconType. Must be one of: ' + validIconTypes.join(', ') });
    }

    // Create marker
    const marker = new CustomMarker({
      userId: req.user.userId,
      latitude,
      longitude,
      iconType,
      title,
      description: description || '',
      isPublic: isPublic !== undefined ? isPublic : true
    });

    await marker.save();

    // Emit to all connected clients
    io.emit('markerAdded', {
      id: marker._id,
      userId: marker.userId,
      latitude: marker.latitude,
      longitude: marker.longitude,
      iconType: marker.iconType,
      title: marker.title,
      description: marker.description,
      isPublic: marker.isPublic,
      timestamp: marker.timestamp
    });

    res.status(201).json({
      message: 'Marker created successfully',
      marker: {
        id: marker._id,
        userId: marker.userId,
        latitude: marker.latitude,
        longitude: marker.longitude,
        iconType: marker.iconType,
        title: marker.title,
        description: marker.description,
        isPublic: marker.isPublic,
        timestamp: marker.timestamp
      }
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Get all public markers or user's own markers
app.get('/api/markers', authenticateToken, async (req, res) => {
  try {
    const { userMarkers } = req.query;
    
    let query = { isPublic: true };
    if (userMarkers === 'true') {
      query = { userId: req.user.userId };
    }

    const markers = await CustomMarker.find(query)
      .populate('userId', 'username')
      .sort({ timestamp: -1 });

    res.json(markers.map(marker => ({
      id: marker._id,
      userId: marker.userId._id,
      username: marker.userId.username,
      latitude: marker.latitude,
      longitude: marker.longitude,
      iconType: marker.iconType,
      title: marker.title,
      description: marker.description,
      isPublic: marker.isPublic,
      timestamp: marker.timestamp
    })));
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Update a marker
app.put('/api/markers/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { title, description, isPublic } = req.body;

    const marker = await CustomMarker.findOne({ _id: id, userId: req.user.userId });
    if (!marker) {
      return res.status(404).json({ message: 'Marker not found or access denied' });
    }

    // Update fields
    if (title !== undefined) marker.title = title;
    if (description !== undefined) marker.description = description;
    if (isPublic !== undefined) marker.isPublic = isPublic;

    await marker.save();

    // Emit to all connected clients
    io.emit('markerUpdated', {
      id: marker._id,
      userId: marker.userId,
      latitude: marker.latitude,
      longitude: marker.longitude,
      iconType: marker.iconType,
      title: marker.title,
      description: marker.description,
      isPublic: marker.isPublic,
      timestamp: marker.timestamp
    });

    res.json({
      message: 'Marker updated successfully',
      marker: {
        id: marker._id,
        userId: marker.userId,
        latitude: marker.latitude,
        longitude: marker.longitude,
        iconType: marker.iconType,
        title: marker.title,
        description: marker.description,
        isPublic: marker.isPublic,
        timestamp: marker.timestamp
      }
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Delete a marker
app.delete('/api/markers/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;

    const marker = await CustomMarker.findOne({ _id: id, userId: req.user.userId });
    if (!marker) {
      return res.status(404).json({ message: 'Marker not found or access denied' });
    }

    await CustomMarker.findByIdAndDelete(id);

    // Emit to all connected clients
    io.emit('markerDeleted', {
      id: marker._id,
      userId: marker.userId,
      latitude: marker.latitude,
      longitude: marker.longitude
    });

    res.json({ message: 'Marker deleted successfully' });
  } catch (error) {
    res.status(500).json({ message: 'Server error', error: error.message });
  }
});

// Socket.io connection handling
io.on('connection', (socket) => {

  socket.on('disconnect', () => {
  });
});

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
});

