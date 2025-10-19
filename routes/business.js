const express = require('express');
const { body, validationResult, query } = require('express-validator');

const Business = require('../models/Business');
const Review = require('../models/Review');
const auth = require('../middleware/auth');
const googleService = require('../services/googleService');
const aiService = require('../services/aiService');

const router = express.Router();

// Get user's businesses
router.get('/', auth, async (req, res) => {
  try {
    const businesses = await Business.find({ 
      userId: req.userId, 
      isActive: true 
    }).select('-gmbData.accessToken');

    res.json({ businesses });
  } catch (error) {
    console.error('Get businesses error:', error);
    res.status(500).json({ error: 'Server error fetching businesses' });
  }
});

// Search for businesses to add
router.get('/search', [
  auth,
  query('query').isString().isLength({ min: 2 }),
  query('location').optional().isString(),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ 
        error: 'Validation failed', 
        details: errors.array() 
      });
    }

    const { query: searchQuery, location = '' } = req.query;
    
    // Search using Google Places API
    const keywords = searchQuery.split(' ');
    const searchResults = await googleService.searchBusinesses(
      keywords, 
      location,
      process.env.GOOGLE_MAPS_API_KEY
    );

    res.json({ businesses: searchResults });

  } catch (error) {
    console.error('Business search error:', error);
    res.status(500).json({ error: 'Failed to search businesses' });
  }
});

// Add a business from Google My Business
router.post('/add-from-gmb', auth, async (req, res) => {
  try {
    if (!req.user.googleAuth?.accessToken) {
      return res.status(400).json({ error: 'Google account not connected' });
    }

    // Get user's GMB accounts
    const accounts = await googleService.getBusinessAccounts(req.user.googleAuth.accessToken);
    
    if (accounts.length === 0) {
      return res.status(404).json({ error: 'No Google My Business accounts found' });
    }

    // Get locations from all accounts
    const allLocations = [];
    for (const account of accounts) {
      const locations = await googleService.getBusinessLocations(
        account.name.replace('accounts/', ''),
        req.user.googleAuth.accessToken
      );
      allLocations.push(...locations.map(loc => ({ ...loc, accountId: account.name })));
    }

    res.json({ locations: allLocations });

  } catch (error) {
    console.error('GMB fetch error:', error);
    res.status(500).json({ error: 'Failed to fetch Google My Business locations' });
  }
});

// Add a business
router.post('/', [
  auth,
  body('googlePlaceId').isString(),
  body('name').isString().isLength({ min: 1 }),
  body('gmbLocationId').optional().isString(),
  body('accountId').optional().isString(),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ 
        error: 'Validation failed', 
        details: errors.array() 
      });
    }

    const { googlePlaceId, name, gmbLocationId, accountId, address, phone, website, category } = req.body;

    // Check if business already exists
    const existingBusiness = await Business.findOne({
      userId: req.userId,
      googlePlaceId
    });

    if (existingBusiness) {
      return res.status(400).json({ error: 'Business already added' });
    }

    // Create business
    const business = new Business({
      userId: req.userId,
      googlePlaceId,
      name,
      address,
      phone,
      website,
      category,
      gmbData: {
        locationId: gmbLocationId,
        accountId,
        isVerified: !!gmbLocationId,
        isPublished: true
      }
    });

    await business.save();

    // If GMB location, start monitoring
    if (gmbLocationId) {
      business.monitoring.isActive = true;
      await business.save();
      
      // Trigger initial review fetch
      // This could be done asynchronously
    }

    res.status(201).json({ 
      message: 'Business added successfully',
      business: business.toObject()
    });

  } catch (error) {
    console.error('Add business error:', error);
    res.status(500).json({ error: 'Server error adding business' });
  }
});

// Get single business details
router.get('/:businessId', auth, async (req, res) => {
  try {
    const business = await Business.findOne({
      _id: req.params.businessId,
      userId: req.userId
    });

    if (!business) {
      return res.status(404).json({ error: 'Business not found' });
    }

    // Get recent reviews
    const recentReviews = await Review.find({ businessId: business._id })
      .sort({ publishedTime: -1 })
      .limit(10)
      .select('rating publishedTime analysis.sentiment response.status');

    res.json({ 
      business: business.toObject(),
      recentReviews
    });

  } catch (error) {
    console.error('Get business error:', error);
    res.status(500).json({ error: 'Server error fetching business' });
  }
});

// Update business settings
router.put('/:businessId', [
  auth,
  body('name').optional().isString().isLength({ min: 1 }),
  body('description').optional().isString(),
  body('phone').optional().isString(),
  body('website').optional().isURL(),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ 
        error: 'Validation failed', 
        details: errors.array() 
      });
    }

    const business = await Business.findOne({
      _id: req.params.businessId,
      userId: req.userId
    });

    if (!business) {
      return res.status(404).json({ error: 'Business not found' });
    }

    // Update allowed fields
    const allowedFields = ['name', 'description', 'phone', 'website'];
    allowedFields.forEach(field => {
      if (req.body[field] !== undefined) {
        business[field] = req.body[field];
      }
    });

    await business.save();

    res.json({ 
      message: 'Business updated successfully',
      business: business.toObject()
    });

  } catch (error) {
    console.error('Update business error:', error);
    res.status(500).json({ error: 'Server error updating business' });
  }
});

// Update AI settings for business
router.put('/:businessId/ai-settings', [
  auth,
  body('responseStyle').optional().isIn(['professional', 'friendly', 'casual', 'formal']),
  body('autoRespondEnabled').optional().isBoolean(),
  body('responseDelayMinutes').optional().isInt({ min: 5, max: 1440 }),
  body('onlyRespondToRatingBelow').optional().isFloat({ min: 1, max: 5 }),
  body('includeBusinessInfo').optional().isBoolean(),
  body('signatureMessage').optional().isString().isLength({ max: 100 }),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ 
        error: 'Validation failed', 
        details: errors.array() 
      });
    }

    const business = await Business.findOne({
      _id: req.params.businessId,
      userId: req.userId
    });

    if (!business) {
      return res.status(404).json({ error: 'Business not found' });
    }

    // Update AI settings
    const allowedSettings = [
      'responseStyle', 'autoRespondEnabled', 'responseDelayMinutes',
      'onlyRespondToRatingBelow', 'includeBusinessInfo', 'signatureMessage'
    ];

    allowedSettings.forEach(setting => {
      if (req.body[setting] !== undefined) {
        business.aiSettings[setting] = req.body[setting];
      }
    });

    // Update custom prompts if provided
    if (req.body.customPrompts) {
      Object.assign(business.aiSettings.customPrompts, req.body.customPrompts);
    }

    await business.save();

    res.json({ 
      message: 'AI settings updated successfully',
      aiSettings: business.aiSettings
    });

  } catch (error) {
    console.error('Update AI settings error:', error);
    res.status(500).json({ error: 'Server error updating AI settings' });
  }
});

// Update monitoring settings
router.put('/:businessId/monitoring', [
  auth,
  body('isActive').isBoolean(),
  body('checkFrequency').optional().isInt({ min: 15, max: 1440 }),
  body('newReviewNotifications').optional().isBoolean(),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ 
        error: 'Validation failed', 
        details: errors.array() 
      });
    }

    const business = await Business.findOne({
      _id: req.params.businessId,
      userId: req.userId
    });

    if (!business) {
      return res.status(404).json({ error: 'Business not found' });
    }

    // Check if user has GMB connection for monitoring
    if (req.body.isActive && !business.gmbData.locationId) {
      return res.status(400).json({ 
        error: 'Google My Business connection required for monitoring' 
      });
    }

    // Update monitoring settings
    const allowedSettings = ['isActive', 'checkFrequency', 'newReviewNotifications'];
    allowedSettings.forEach(setting => {
      if (req.body[setting] !== undefined) {
        business.monitoring[setting] = req.body[setting];
      }
    });

    await business.save();

    res.json({ 
      message: 'Monitoring settings updated successfully',
      monitoring: business.monitoring
    });

  } catch (error) {
    console.error('Update monitoring error:', error);
    res.status(500).json({ error: 'Server error updating monitoring settings' });
  }
});

// Get business analytics
router.get('/:businessId/analytics', auth, async (req, res) => {
  try {
    const business = await Business.findOne({
      _id: req.params.businessId,
      userId: req.userId
    });

    if (!business) {
      return res.status(404).json({ error: 'Business not found' });
    }

    // Get review analytics
    const { timeRange = '30' } = req.query;
    const daysAgo = parseInt(timeRange);
    const startDate = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);

    const reviewAnalytics = await Review.aggregate([
      {
        $match: {
          businessId: business._id,
          publishedTime: { $gte: startDate }
        }
      },
      {
        $group: {
          _id: {
            $dateToString: { format: '%Y-%m-%d', date: '$publishedTime' }
          },
          count: { $sum: 1 },
          averageRating: { $avg: '$rating' },
          responses: {
            $sum: { $cond: [{ $ne: ['$response.status', 'none'] }, 1, 0] }
          }
        }
      },
      { $sort: { _id: 1 } }
    ]);

    // Get sentiment trends
    const sentimentTrends = await Review.aggregate([
      {
        $match: {
          businessId: business._id,
          publishedTime: { $gte: startDate }
        }
      },
      {
        $group: {
          _id: {
            date: { $dateToString: { format: '%Y-%m-%d', date: '$publishedTime' } },
            sentiment: '$analysis.sentiment'
          },
          count: { $sum: 1 }
        }
      },
      { $sort: { '_id.date': 1 } }
    ]);

    res.json({
      business: {
        name: business.name,
        analytics: business.analytics,
        performance: business.performance
      },
      reviewTrends: reviewAnalytics,
      sentimentTrends,
      timeRange: daysAgo
    });

  } catch (error) {
    console.error('Business analytics error:', error);
    res.status(500).json({ error: 'Server error fetching analytics' });
  }
});

// Generate business optimization recommendations
router.post('/:businessId/optimize', auth, async (req, res) => {
  try {
    // Check usage limits
    if (!req.user.canUseFeature('businessAnalytics')) {
      return res.status(403).json({ 
        error: 'Usage limit exceeded. Please upgrade your plan.' 
      });
    }

    const business = await Business.findOne({
      _id: req.params.businessId,
      userId: req.userId
    });

    if (!business) {
      return res.status(404).json({ error: 'Business not found' });
    }

    // Get recent reviews for analysis
    const recentReviews = await Review.find({ businessId: business._id })
      .sort({ publishedTime: -1 })
      .limit(50);

    // Generate AI recommendations
    const recommendations = await aiService.generateBusinessOptimizations(
      business, 
      recentReviews
    );

    // Update business last optimized timestamp
    business.performance.lastOptimized = new Date();
    await business.save();

    // Update user usage
    req.user.usage.businessAnalytics.used += 1;
    await req.user.save();

    res.json({
      message: 'Optimization analysis completed',
      recommendations,
      generatedAt: new Date()
    });

  } catch (error) {
    console.error('Business optimization error:', error);
    res.status(500).json({ error: 'Failed to generate optimization recommendations' });
  }
});

// Sync with Google My Business
router.post('/:businessId/sync', auth, async (req, res) => {
  try {
    const business = await Business.findOne({
      _id: req.params.businessId,
      userId: req.userId
    });

    if (!business) {
      return res.status(404).json({ error: 'Business not found' });
    }

    if (!business.gmbData.locationId || !req.user.googleAuth?.accessToken) {
      return res.status(400).json({ 
        error: 'Google My Business connection required' 
      });
    }

    // Sync business information
    const gmbData = await googleService.getBusinessLocations(
      business.gmbData.accountId.replace('accounts/', ''),
      req.user.googleAuth.accessToken
    );

    const locationData = gmbData.find(loc => 
      loc.name === business.gmbData.locationId
    );

    if (locationData) {
      // Update business data
      business.name = locationData.title || business.name;
      business.address = {
        formatted: locationData.address?.addressLines?.join(', ') || business.address.formatted
      };
      business.phone = locationData.phoneNumbers?.primary || business.phone;
      business.website = locationData.websiteUri || business.website;
    }

    // Get fresh insights
    const insights = await googleService.getBusinessInsights(
      business.gmbData.locationId,
      req.user.googleAuth.accessToken
    );

    Object.assign(business.analytics, insights);
    await business.save();

    res.json({ 
      message: 'Business synced successfully',
      lastSynced: new Date()
    });

  } catch (error) {
    console.error('Business sync error:', error);
    res.status(500).json({ error: 'Failed to sync with Google My Business' });
  }
});

// Delete business
router.delete('/:businessId', auth, async (req, res) => {
  try {
    const business = await Business.findOne({
      _id: req.params.businessId,
      userId: req.userId
    });

    if (!business) {
      return res.status(404).json({ error: 'Business not found' });
    }

    // Soft delete - mark as inactive
    business.isActive = false;
    business.monitoring.isActive = false;
    await business.save();

    res.json({ message: 'Business removed successfully' });

  } catch (error) {
    console.error('Delete business error:', error);
    res.status(500).json({ error: 'Server error removing business' });
  }
});

module.exports = router;