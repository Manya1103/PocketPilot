const Tesseract = require('tesseract.js');
const sharp = require('sharp');
const path = require('path');

class OCRService {
  /**
   * Process receipt image and extract data
   */
  async processReceipt(imagePath) {
    try {
      // Preprocess image for better OCR accuracy
      const processedImagePath = await this.preprocessImage(imagePath);
      
      // Perform OCR
      const { data: { text } } = await Tesseract.recognize(
        processedImagePath,
        'eng',
        {
          logger: info => console.log(info)
        }
      );
      
      // Extract structured data
      const extractedData = this.extractReceiptData(text);
      
      return {
        success: true,
        rawText: text,
        extractedData
      };
    } catch (error) {
      console.error('OCR Error:', error);
      return {
        success: false,
        error: error.message
      };
    }
  }

  /**
   * Preprocess image for better OCR accuracy
   */
  async preprocessImage(imagePath) {
    const outputPath = imagePath.replace(path.extname(imagePath), '_processed.jpg');
    
    await sharp(imagePath)
      .resize(2000, null, { fit: 'inside', withoutEnlargement: true })
      .grayscale()
      .normalize()
      .sharpen()
      .toFile(outputPath);
    
    return outputPath;
  }

  /**
   * Extract structured data from OCR text
   */
  extractReceiptData(text) {
    const lines = text.split('\n').filter(line => line.trim());
    
    // Extract amount
    const amount = this.extractAmount(text);
    
    // Extract date
    const date = this.extractDate(text);
    
    // Extract vendor
    const vendor = this.extractVendor(lines);
    
    // Extract items
    const items = this.extractItems(lines);
    
    return {
      amount,
      date,
      vendor,
      items,
      confidence: this.calculateConfidence(amount, date, vendor)
    };
  }

  /**
   * Extract amount from text
   */
  extractAmount(text) {
    // Pattern for Indian currency (₹) and numbers
    const patterns = [
      /(?:total|amount|rs\.?|₹)\s*:?\s*(\d+(?:,\d+)*(?:\.\d{2})?)/gi,
      /₹\s*(\d+(?:,\d+)*(?:\.\d{2})?)/g,
      /(?:^|\s)(\d+(?:,\d+)*(?:\.\d{2})?)\s*(?:rs|rupees)/gi
    ];
    
    const amounts = [];
    patterns.forEach(pattern => {
      const matches = text.matchAll(pattern);
      for (const match of matches) {
        const numStr = match[1].replace(/,/g, '');
        const num = parseFloat(numStr);
        if (num > 0 && num < 1000000) { // Reasonable amount range
          amounts.push(num);
        }
      }
    });
    
    // Return the largest amount found (likely to be total)
    return amounts.length > 0 ? Math.max(...amounts) : null;
  }

  /**
   * Extract date from text
   */
  extractDate(text) {
    // Various date formats
    const patterns = [
      /(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/,
      /(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{2,4})/i,
      /(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/
    ];
    
    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match) {
        try {
          const dateStr = match[0];
          const date = new Date(dateStr);
          if (date.toString() !== 'Invalid Date') {
            return date;
          }
        } catch (e) {
          continue;
        }
      }
    }
    
    return new Date(); // Default to current date if not found
  }

  /**
   * Extract vendor/store name (usually at top of receipt)
   */
  extractVendor(lines) {
    // First few non-empty lines usually contain vendor name
    const candidateLines = lines.slice(0, 5).filter(line => 
      line.length > 3 && 
      !/^\d+$/.test(line) && 
      !line.includes('RECEIPT')
    );
    
    return candidateLines[0] || 'Unknown Vendor';
  }

  /**
   * Extract item list from receipt
   */
  extractItems(lines) {
    const items = [];
    const itemPattern = /([a-zA-Z\s]+)\s+(\d+(?:,\d+)*(?:\.\d{2})?)/;
    
    lines.forEach(line => {
      const match = line.match(itemPattern);
      if (match && match[1].length > 2) {
        items.push({
          name: match[1].trim(),
          price: parseFloat(match[2].replace(/,/g, ''))
        });
      }
    });
    
    return items;
  }

  /**
   * Calculate confidence score for extracted data
   */
  calculateConfidence(amount, date, vendor) {
    let score = 0;
    if (amount && amount > 0) score += 40;
    if (date) score += 30;
    if (vendor && vendor !== 'Unknown Vendor') score += 30;
    return score;
  }
}

module.exports = new OCRService();
