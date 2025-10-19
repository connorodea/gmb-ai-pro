#!/bin/bash

# GMB AI Pro - Production Startup Script

set -e  # Exit on any error

echo "🚀 Starting GMB AI Pro..."

# Check if environment file exists
if [ ! -f .env ]; then
    echo "❌ .env file not found. Please copy .env.example to .env and configure it."
    exit 1
fi

# Load environment variables
source .env

# Validate required environment variables
required_vars=(
    "JWT_SECRET"
    "OPENAI_API_KEY"
    "GOOGLE_CLIENT_ID"
    "GOOGLE_CLIENT_SECRET"
    "STRIPE_SECRET_KEY"
)

for var in "${required_vars[@]}"; do
    if [ -z "${!var}" ]; then
        echo "❌ Required environment variable $var is not set"
        exit 1
    fi
done

echo "✅ Environment variables validated"

# Create necessary directories
mkdir -p logs
mkdir -p data/uploads

echo "✅ Directories created"

# Install dependencies if node_modules doesn't exist
if [ ! -d "node_modules" ]; then
    echo "📦 Installing dependencies..."
    npm install
fi

# Install client dependencies if needed
if [ ! -d "client/node_modules" ]; then
    echo "📦 Installing client dependencies..."
    cd client && npm install && cd ..
fi

# Build client for production
echo "🏗️  Building client..."
cd client && npm run build && cd ..

echo "✅ Client built successfully"

# Run database migrations or setup if needed
echo "🗄️  Setting up database..."
# Add any database setup commands here

# Start the application
echo "🎯 Starting the application..."

if [ "$NODE_ENV" = "production" ]; then
    echo "🚀 Starting in production mode..."
    npm start
else
    echo "🔧 Starting in development mode..."
    npm run dev
fi