require('dotenv').config();
const express = require('express');
const cors = require('cors');
const Anthropic = require('@anthropic-ai/sdk');

const app = express();
app.use(cors());
app.use(express.json());

const anthropic = new Anthropic({ apiKey: process.env.CLAUDE_API_KEY });
const { GoogleGenerativeAI } = require("@google/generative-ai");

// Replace Anthropic with Gemini
// const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
// const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });

// app.post('/heal', async (req, res) => {
//     const { logs } = req.body;
// console.log({logs});

//     try {
//         const prompt = `You are a Senior Frontend Engineer. Analyze these Jenkins logs and return ONLY a JSON object with "explanation" and "suggestedFix" keys. Logs: ${logs}`;
        
//         const result = await model.generateContent(prompt);
//         const response = await result.response;
//         let text = response.text();

//         // Clean any markdown backticks if Gemini adds them
//         const jsonContent = text.replace(/```json|```/g, "").trim();
//         res.json(JSON.parse(jsonContent));
        
//     } catch (error) {
//         console.error(error);
//         res.status(500).json({ explanation: "Gemini error", suggestedFix: "Check logs" });
//     }
// });

app.post('/heal', async (req, res) => {
    const { logs } = req.body;

    try {
        const msg = await anthropic.messages.create({
            model: "claude-sonnet-4-6",
            max_tokens: 1500,
            system: "You are a Senior Frontend Engineer at Leap Finance. Analyze the logs and return ONLY a JSON object: { \"explanation\": \"...\", \"suggestedFix\": \"...\" }",
            messages: [{ role: "user", content: `Analyze these logs: ${logs}` }]
        });

        const rawText = msg.content[0].text;
        console.log("--- CLAUDE RAW OUTPUT START ---");
        console.log(rawText);
        console.log("--- CLAUDE RAW OUTPUT END ---");

        // 1. Find the first '{' and the last '}'
        const firstBrace = rawText.indexOf('{');
        const lastBrace = rawText.lastIndexOf('}');

        if (firstBrace === -1 || lastBrace === -1) {
            throw new Error("No JSON found in Claude's response");
        }

        // 2. Extract just the JSON string
        const jsonString = rawText.substring(firstBrace, lastBrace + 1);

        // 3. Parse and send
        const result = JSON.parse(jsonString);
        res.json(result);

    } catch (error) {
        console.error("SERVER ERROR:", error.message);
        res.status(500).json({ 
            explanation: "Failed to parse AI response.", 
            suggestedFix: "Check terminal logs for the raw response." 
        });
    }
});


app.listen(process.env.PORT, () => console.log(`Healer Proxy running on http://localhost:${process.env.PORT}`));