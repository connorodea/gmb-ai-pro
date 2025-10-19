const request = require('supertest');
const express = require('express');
const mongoose = require('mongoose');

// Import app components
const authRoutes = require('../routes/auth');
const User = require('../models/User');

// Create test app
const app = express();
app.use(express.json());
app.use('/api/auth', authRoutes);

describe('Authentication API', () => {
  describe('POST /api/auth/register', () => {
    it('should register a new user successfully', async () => {
      const userData = {
        email: 'test@example.com',
        password: 'password123',
        firstName: 'John',
        lastName: 'Doe',
        company: 'Test Company'
      };

      const response = await request(app)
        .post('/api/auth/register')
        .send(userData)
        .expect(201);

      expect(response.body).toHaveProperty('token');
      expect(response.body).toHaveProperty('user');
      expect(response.body.user.email).toBe(userData.email);
      expect(response.body.user).not.toHaveProperty('password');
    });

    it('should not register user with invalid email', async () => {
      const userData = {
        email: 'invalid-email',
        password: 'password123',
        firstName: 'John',
        lastName: 'Doe'
      };

      const response = await request(app)
        .post('/api/auth/register')
        .send(userData)
        .expect(400);

      expect(response.body).toHaveProperty('error');
    });

    it('should not register user with short password', async () => {
      const userData = {
        email: 'test@example.com',
        password: '123',
        firstName: 'John',
        lastName: 'Doe'
      };

      const response = await request(app)
        .post('/api/auth/register')
        .send(userData)
        .expect(400);

      expect(response.body).toHaveProperty('error');
    });

    it('should not register duplicate email', async () => {
      const userData = {
        email: 'test@example.com',
        password: 'password123',
        firstName: 'John',
        lastName: 'Doe'
      };

      // Register first user
      await request(app)
        .post('/api/auth/register')
        .send(userData)
        .expect(201);

      // Try to register same email
      const response = await request(app)
        .post('/api/auth/register')
        .send(userData)
        .expect(400);

      expect(response.body.error).toBe('User already exists');
    });
  });

  describe('POST /api/auth/login', () => {
    beforeEach(async () => {
      // Create test user
      const user = new User({
        email: 'test@example.com',
        password: 'password123',
        firstName: 'John',
        lastName: 'Doe'
      });
      await user.save();
    });

    it('should login with valid credentials', async () => {
      const response = await request(app)
        .post('/api/auth/login')
        .send({
          email: 'test@example.com',
          password: 'password123'
        })
        .expect(200);

      expect(response.body).toHaveProperty('token');
      expect(response.body).toHaveProperty('user');
      expect(response.body.user.email).toBe('test@example.com');
    });

    it('should not login with invalid email', async () => {
      const response = await request(app)
        .post('/api/auth/login')
        .send({
          email: 'nonexistent@example.com',
          password: 'password123'
        })
        .expect(401);

      expect(response.body.error).toBe('Invalid credentials');
    });

    it('should not login with invalid password', async () => {
      const response = await request(app)
        .post('/api/auth/login')
        .send({
          email: 'test@example.com',
          password: 'wrongpassword'
        })
        .expect(401);

      expect(response.body.error).toBe('Invalid credentials');
    });
  });
});

describe('AI Service Tests', () => {
  const aiService = require('../services/aiService');

  describe('generateReviewResponse', () => {
    it('should generate response for positive review', async () => {
      const mockReview = {
        text: 'Great service, loved the food!',
        rating: 5,
        reviewer: { name: 'John Doe' },
        analysis: { sentiment: 'positive' }
      };

      const mockBusiness = {
        name: 'Test Restaurant',
        category: 'Restaurant',
        aiSettings: {
          responseStyle: 'professional',
          includeBusinessInfo: true
        }
      };

      // Mock OpenAI API call
      const mockResponse = {
        choices: [{
          message: {
            content: 'Thank you so much for your wonderful review, John! We\'re thrilled to hear you loved our food and service. We look forward to serving you again soon at Test Restaurant!'
          }
        }]
      };

      // You would need to mock the OpenAI API here
      // For now, we'll skip this test or use a mock
    }, 10000);
  });

  describe('analyzeReviewSentiment', () => {
    it('should analyze positive review sentiment', async () => {
      const reviewText = 'Amazing food and excellent service!';
      const rating = 5;

      // This would require mocking the OpenAI API
      // For now, test the fallback logic
      const result = aiService.ratingToScore(rating);
      expect(result).toBe(1); // Should be 1 for 5-star rating
    });

    it('should analyze negative review sentiment', async () => {
      const rating = 1;
      const result = aiService.ratingToScore(rating);
      expect(result).toBe(-1); // Should be -1 for 1-star rating
    });
  });
});

describe('User Model Tests', () => {
  it('should create user with hashed password', async () => {
    const userData = {
      email: 'test@example.com',
      password: 'password123',
      firstName: 'John',
      lastName: 'Doe'
    };

    const user = new User(userData);
    await user.save();

    expect(user.password).not.toBe('password123');
    expect(user.password.length).toBeGreaterThan(20);
  });

  it('should compare passwords correctly', async () => {
    const user = new User({
      email: 'test@example.com',
      password: 'password123',
      firstName: 'John',
      lastName: 'Doe'
    });
    await user.save();

    const isValid = await user.comparePassword('password123');
    const isInvalid = await user.comparePassword('wrongpassword');

    expect(isValid).toBe(true);
    expect(isInvalid).toBe(false);
  });

  it('should check feature usage limits', async () => {
    const user = new User({
      email: 'test@example.com',
      password: 'password123',
      firstName: 'John',
      lastName: 'Doe',
      subscription: { plan: 'starter' },
      usage: {
        reviewResponses: { used: 5, limit: 100 }
      }
    });

    expect(user.canUseFeature('reviewResponses')).toBe(true);

    user.usage.reviewResponses.used = 100;
    expect(user.canUseFeature('reviewResponses')).toBe(false);
  });

  it('should update usage limits based on subscription plan', async () => {
    const user = new User({
      email: 'test@example.com',
      password: 'password123',
      firstName: 'John',
      lastName: 'Doe',
      subscription: { plan: 'professional' }
    });

    user.updateUsageLimits();

    expect(user.usage.reviewResponses.limit).toBe(500);
    expect(user.usage.businessAnalytics.limit).toBe(20);
  });
});