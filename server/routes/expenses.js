const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs').promises;
const auth = require('../middleware/auth');
const Expense = require('../models/Expense');
const ocrService = require('../services/ocr');
const categorizationService = require('../services/categorization');

// Configure multer for file uploads
const storage = multer.diskStorage({
  destination: async (req, file, cb) => {
    const uploadDir = 'uploads/receipts';
    await fs.mkdir(uploadDir, { recursive: true });
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    cb(null, `${Date.now()}-${file.originalname}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
  fileFilter: (req, file, cb) => {
    const filetypes = /jpeg|jpg|png|pdf/;
    const extname = filetypes.test(path.extname(file.originalname).toLowerCase());
    const mimetype = filetypes.test(file.mimetype);
    if (mimetype && extname) {
      return cb(null, true);
    }
    cb(new Error('Only image files are allowed'));
  }
});

// @route   POST /api/expenses
// @desc    Create expense
// @access  Private
router.post('/', auth, async (req, res) => {
  try {
    const { amount, category, description, vendor, date, paymentMethod, tags, notes } = req.body;

    // Auto-categorize if not provided
    let finalCategory = category;
    if (!finalCategory && (description || vendor)) {
      finalCategory = categorizationService.categorize(
        `${description || ''} ${vendor || ''}`,
        amount
      );
    }

    const expense = new Expense({
      user: req.user._id,
      amount,
      category: finalCategory || 'other',
      description,
      vendor,
      date: date || Date.now(),
      paymentMethod,
      tags,
      notes
    });

    await expense.save();

    res.status(201).json({ success: true, expense });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/expenses/scan
// @desc    Scan receipt and create expense
// @access  Private
router.post('/scan', auth, upload.single('receipt'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded' });
    }

    // Process receipt with OCR
    const ocrResult = await ocrService.processReceipt(req.file.path);

    if (!ocrResult.success) {
      return res.status(400).json({ success: false, message: 'Failed to process receipt' });
    }

    const { extractedData } = ocrResult;

    // Auto-categorize based on vendor and items
    const category = categorizationService.categorize(
      `${extractedData.vendor || ''} ${extractedData.items?.map(i => i.name).join(' ') || ''}`,
      extractedData.amount
    );

    // Create expense
    const expense = new Expense({
      user: req.user._id,
      amount: extractedData.amount || 0,
      category,
      vendor: extractedData.vendor,
      date: extractedData.date,
      receiptImage: req.file.path,
      extractedData,
      description: `Scanned from receipt - ${extractedData.vendor || 'Unknown'}`
    });

    await expense.save();

    res.status(201).json({
      success: true,
      expense,
      ocrData: extractedData,
      confidence: extractedData.confidence
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/expenses
// @desc    Get all expenses for user
// @access  Private
router.get('/', auth, async (req, res) => {
  try {
    const { startDate, endDate, category, minAmount, maxAmount, page = 1, limit = 50 } = req.query;

    const query = { user: req.user._id };

    // Apply filters
    if (startDate || endDate) {
      query.date = {};
      if (startDate) query.date.$gte = new Date(startDate);
      if (endDate) query.date.$lte = new Date(endDate);
    }

    if (category) query.category = category;

    if (minAmount || maxAmount) {
      query.amount = {};
      if (minAmount) query.amount.$gte = parseFloat(minAmount);
      if (maxAmount) query.amount.$lte = parseFloat(maxAmount);
    }

    const expenses = await Expense.find(query)
      .sort({ date: -1 })
      .limit(limit * 1)
      .skip((page - 1) * limit);

    const total = await Expense.countDocuments(query);

    res.json({
      success: true,
      expenses,
      pagination: {
        total,
        page: parseInt(page),
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/expenses/:id
// @desc    Get expense by ID
// @access  Private
router.get('/:id', auth, async (req, res) => {
  try {
    const expense = await Expense.findOne({
      _id: req.params.id,
      user: req.user._id
    });

    if (!expense) {
      return res.status(404).json({ success: false, message: 'Expense not found' });
    }

    res.json({ success: true, expense });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   PUT /api/expenses/:id
// @desc    Update expense
// @access  Private
router.put('/:id', auth, async (req, res) => {
  try {
    let expense = await Expense.findOne({
      _id: req.params.id,
      user: req.user._id
    });

    if (!expense) {
      return res.status(404).json({ success: false, message: 'Expense not found' });
    }

    const updates = req.body;
    Object.keys(updates).forEach(key => {
      expense[key] = updates[key];
    });

    await expense.save();

    res.json({ success: true, expense });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   DELETE /api/expenses/:id
// @desc    Delete expense
// @access  Private
router.delete('/:id', auth, async (req, res) => {
  try {
    const expense = await Expense.findOneAndDelete({
      _id: req.params.id,
      user: req.user._id
    });

    if (!expense) {
      return res.status(404).json({ success: false, message: 'Expense not found' });
    }

    res.json({ success: true, message: 'Expense deleted' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/expenses/categorize
// @desc    Get category suggestion
// @access  Private
router.post('/categorize', auth, async (req, res) => {
  try {
    const { text, amount } = req.body;
    const category = categorizationService.categorize(text, amount);
    const tags = categorizationService.suggestTags(text);

    res.json({ success: true, category, tags });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
