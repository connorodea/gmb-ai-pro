const OpenAI = require('openai');
const winston = require('winston');

const logger = winston.createLogger({
  level: 'info',
  format: winston.format.json(),
  transports: [
    new winston.transports.File({ filename: 'logs/ai-service.log' }),
    new winston.transports.Console()
  ]
});

class AIService {
  constructor() {
    this.openai = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY
    });
  }

  async generateReviewResponse(review, business, customSettings = {}) {
    try {
      const prompt = this.buildResponsePrompt(review, business, customSettings);
      
      const completion = await this.openai.chat.completions.create({
        model: "gpt-4",
        messages: [
          {
            role: "system",
            content: this.getSystemPrompt(business, customSettings)
          },
          {
            role: "user",
            content: prompt
          }
        ],
        max_tokens: 300,
        temperature: 0.7,
        presence_penalty: 0.1,
        frequency_penalty: 0.1
      });

      const response = completion.choices[0].message.content.trim();
      
      // Log the generation
      logger.info('AI response generated', {
        businessId: business._id,
        reviewRating: review.rating,
        responseLength: response.length
      });

      return {
        text: response,
        model: 'gpt-4',
        promptUsed: prompt,
        confidence: this.calculateConfidence(completion),
        generatedAt: new Date()
      };

    } catch (error) {
      logger.error('AI response generation failed', {
        error: error.message,
        businessId: business._id,
        reviewId: review._id
      });
      throw new Error(`AI service error: ${error.message}`);
    }
  }

  buildResponsePrompt(review, business, customSettings) {
    const sentiment = review.analysis?.sentiment || this.inferSentiment(review.rating);
    const businessInfo = this.formatBusinessInfo(business);
    
    let prompt = `Business: ${business.name}\n`;
    prompt += `Business Info: ${businessInfo}\n`;
    prompt += `Review Rating: ${review.rating}/5 stars\n`;
    prompt += `Review Text: "${review.text || 'No text provided'}"\n`;
    prompt += `Reviewer: ${review.reviewer?.name || 'Anonymous'}\n`;
    prompt += `Sentiment: ${sentiment}\n\n`;

    // Add custom prompts if available
    if (customSettings.customPrompts) {
      const customPrompt = customSettings.customPrompts[sentiment];
      if (customPrompt) {
        prompt += `Special Instructions: ${customPrompt}\n`;
      }
    }

    prompt += this.getResponseInstructions(sentiment, customSettings);

    return prompt;
  }

  getSystemPrompt(business, customSettings) {
    const tone = customSettings.responseStyle || business.aiSettings?.responseStyle || 'professional';
    
    return `You are an AI assistant helping ${business.name} respond to Google My Business reviews. 

IMPORTANT GUIDELINES:
- Write responses in a ${tone} tone
- Keep responses between 50-150 words
- Always thank the reviewer
- Address specific points mentioned in the review
- Include the business name naturally
- For negative reviews: acknowledge concerns, apologize if appropriate, offer solutions
- For positive reviews: express gratitude, highlight what they mentioned
- Never mention this is AI-generated
- Use proper grammar and spelling
- Be authentic and conversational
- Avoid overly sales-focused language
- ${customSettings.includeBusinessInfo ? 'Include relevant business information when helpful' : 'Keep business details minimal'}

Business Context:
- Business: ${business.name}
- Category: ${business.category || 'Local business'}
- Description: ${business.description || 'Not provided'}
${customSettings.signatureMessage ? `- Signature: ${customSettings.signatureMessage}` : ''}`;
  }

  getResponseInstructions(sentiment, customSettings) {
    const instructions = {
      positive: `Generate a warm, appreciative response that:
- Thanks the reviewer enthusiastically
- Mentions specific positive aspects they highlighted
- Invites them to return
- Keeps the positive momentum going`,

      neutral: `Generate a balanced, professional response that:
- Thanks the reviewer for their feedback
- Addresses any specific points mentioned
- Shows commitment to improvement
- Invites further engagement`,

      negative: `Generate a thoughtful, solution-focused response that:
- Acknowledges their concerns sincerely
- Apologizes where appropriate (without admitting fault)
- Offers specific solutions or next steps
- Provides contact information for follow-up
- Shows commitment to improvement
- Remains professional and helpful`
    };

    return instructions[sentiment] || instructions.neutral;
  }

  formatBusinessInfo(business) {
    let info = business.name;
    if (business.category) info += ` (${business.category})`;
    if (business.address?.city) info += ` in ${business.address.city}`;
    return info;
  }

  inferSentiment(rating) {
    if (rating >= 4) return 'positive';
    if (rating >= 3) return 'neutral';
    return 'negative';
  }

  calculateConfidence(completion) {
    // Simple confidence calculation based on response consistency
    const response = completion.choices[0];
    if (response.finish_reason === 'stop') return 0.9;
    if (response.finish_reason === 'length') return 0.7;
    return 0.5;
  }

  async analyzeReviewSentiment(reviewText, rating) {
    try {
      if (!reviewText || reviewText.trim().length === 0) {
        return {
          sentiment: this.inferSentiment(rating),
          sentimentScore: this.ratingToScore(rating),
          topics: [],
          keywords: [],
          confidence: 0.8
        };
      }

      const completion = await this.openai.chat.completions.create({
        model: "gpt-3.5-turbo",
        messages: [
          {
            role: "system",
            content: `Analyze this review and return a JSON object with:
- sentiment: "positive", "neutral", or "negative"
- sentimentScore: number between -1 (very negative) and 1 (very positive)
- topics: array of main topics discussed (e.g., ["food quality", "service", "atmosphere"])
- keywords: array of important keywords from the review
- urgency: "low", "medium", or "high" based on how urgent a response seems
- categories: array of categories like ["complaint", "compliment", "suggestion", "question"]

Return only valid JSON.`
          },
          {
            role: "user",
            content: `Review (${rating}/5 stars): "${reviewText}"`
          }
        ],
        max_tokens: 200,
        temperature: 0.3
      });

      const analysis = JSON.parse(completion.choices[0].message.content);
      analysis.confidence = this.calculateConfidence(completion);
      
      return analysis;

    } catch (error) {
      logger.error('Sentiment analysis failed', { error: error.message });
      
      // Fallback analysis
      return {
        sentiment: this.inferSentiment(rating),
        sentimentScore: this.ratingToScore(rating),
        topics: [],
        keywords: this.extractSimpleKeywords(reviewText),
        urgency: rating <= 2 ? 'high' : 'low',
        categories: rating >= 4 ? ['compliment'] : ['complaint'],
        confidence: 0.5
      };
    }
  }

  ratingToScore(rating) {
    // Convert 1-5 rating to -1 to 1 scale
    return (rating - 3) / 2;
  }

  extractSimpleKeywords(text) {
    if (!text) return [];
    
    const commonWords = new Set([
      'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 
      'of', 'with', 'by', 'is', 'was', 'are', 'were', 'be', 'been', 'have', 
      'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could', 'should',
      'i', 'you', 'he', 'she', 'it', 'we', 'they', 'this', 'that', 'these', 'those'
    ]);

    return text
      .toLowerCase()
      .replace(/[^\w\s]/g, '')
      .split(/\s+/)
      .filter(word => word.length > 3 && !commonWords.has(word))
      .slice(0, 10);
  }

  async generateBusinessOptimizations(business, reviews) {
    try {
      const recentReviews = reviews.slice(0, 20); // Last 20 reviews
      const reviewSummary = this.summarizeReviews(recentReviews);

      const completion = await this.openai.chat.completions.create({
        model: "gpt-4",
        messages: [
          {
            role: "system",
            content: `You are a local SEO and business optimization expert. Analyze the business data and reviews to provide actionable recommendations for improving their Google My Business presence and customer satisfaction.

Return a JSON object with:
- overallScore: number 0-100 (current optimization score)
- strengths: array of what they're doing well
- weaknesses: array of areas needing improvement  
- recommendations: array of specific actionable recommendations
- priorityActions: array of top 3 most impactful actions to take
- keywordOpportunities: array of keywords they should target
- competitorInsights: array of insights about market positioning`
          },
          {
            role: "user",
            content: `Business: ${business.name}
Category: ${business.category || 'Not specified'}
Current Rating: ${business.analytics.averageRating}/5
Total Reviews: ${business.analytics.totalReviews}
Response Rate: ${business.analytics.responseRate}%

Recent Review Summary:
${reviewSummary}

Business Description: ${business.description || 'None provided'}
Website: ${business.website || 'None'}

Provide optimization recommendations.`
          }
        ],
        max_tokens: 800,
        temperature: 0.7
      });

      return JSON.parse(completion.choices[0].message.content);

    } catch (error) {
      logger.error('Business optimization analysis failed', { error: error.message });
      throw error;
    }
  }

  summarizeReviews(reviews) {
    const sentiments = reviews.map(r => r.analysis?.sentiment || this.inferSentiment(r.rating));
    const sentimentCounts = sentiments.reduce((acc, s) => {
      acc[s] = (acc[s] || 0) + 1;
      return acc;
    }, {});

    const avgRating = reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length;
    const topics = reviews.flatMap(r => r.analysis?.topics || []);
    const topTopics = this.getTopItems(topics, 5);

    return `Average Rating: ${avgRating.toFixed(1)}
Sentiment Distribution: ${Object.entries(sentimentCounts).map(([k,v]) => `${k}: ${v}`).join(', ')}
Common Topics: ${topTopics.join(', ')}
Total Reviews Analyzed: ${reviews.length}`;
  }

  getTopItems(array, limit) {
    const counts = array.reduce((acc, item) => {
      acc[item] = (acc[item] || 0) + 1;
      return acc;
    }, {});

    return Object.entries(counts)
      .sort(([,a], [,b]) => b - a)
      .slice(0, limit)
      .map(([item]) => item);
  }
}

module.exports = new AIService();