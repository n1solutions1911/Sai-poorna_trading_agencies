import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import { fileURLToPath } from "url";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import admin from "firebase-admin";

// Initialize Firebase Admin
if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
  try {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });
    console.log("Firebase Admin initialized successfully");
  } catch (err) {
    console.error("Failed to initialize Firebase Admin:", err);
  }
} else {
  console.warn("FIREBASE_SERVICE_ACCOUNT_JSON not found. Push notifications will not work.");
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = 3000;

  // Security headers
  app.use(helmet({
    contentSecurityPolicy: false, // Disable CSP for development/iframe compatibility
    crossOriginEmbedderPolicy: false
  }));

  // Rate limiting
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 1000, // Limit each IP to 1000 requests per windowMs
    standardHeaders: true,
    legacyHeaders: false,
    message: "Too many requests from this IP, please try again later."
  });
  app.use("/api/", limiter);

  app.use(express.json());

  // API routes
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok" });
  });

  // Send Push Notification
  app.post("/api/notifications/send", async (req, res) => {
    const { tokens: providedTokens, gymId, senderId, title, body, data } = req.body;

    if (!admin.apps.length) {
      return res.status(500).json({ error: "Firebase Admin not initialized" });
    }

    let tokens = providedTokens || [];

    // If gymId is provided, fetch all member tokens
    if (gymId) {
      try {
        const usersSnap = await admin.firestore().collection('users')
          .where('gymId', '==', gymId)
          .get();
        
        usersSnap.forEach(doc => {
          const userData = doc.data();
          if (doc.id !== senderId && userData.fcmTokens && Array.isArray(userData.fcmTokens)) {
            tokens.push(...userData.fcmTokens);
          }
        });
      } catch (err) {
        console.error("Error fetching gym tokens:", err);
      }
    }

    // Remove duplicates
    tokens = [...new Set(tokens)];

    if (!tokens || !tokens.length) {
      return res.json({ success: true, message: "No tokens found to send to" });
    }

    try {
      const message = {
        notification: { title, body },
        data: data || {},
      };

      // Send to batches of 500 (FCM limit)
      const responses = [];
      for (let i = 0; i < tokens.length; i += 500) {
        const batch = tokens.slice(i, i + 500);
        const response = await admin.messaging().sendEachForMulticast({
          ...message,
          tokens: batch
        });
        responses.push(response);
      }
      
      res.json({ success: true, responses });
    } catch (err) {
      console.error("Error sending push notification:", err);
      res.status(500).json({ error: "Failed to send notification" });
    }
  });

  // APK Auth Helper
  // This route is intended to be opened in the external browser from the APK
  app.get("/api/auth/apk-login", (req, res) => {
    // Redirect to a page that handles Firebase Auth in the browser
    // After login, that page will redirect back to the app via deep link
    res.send(`
      <html>
        <head>
          <title>GymCare Login</title>
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <style>
            body { font-family: sans-serif; display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; background: #0A0A0B; color: white; margin: 0; }
            .btn { background: #FF7A30; color: white; border: none; padding: 15px 30px; borderRadius: 12px; font-weight: bold; cursor: pointer; text-decoration: none; }
          </style>
        </head>
        <body>
          <h2>GymCare APK Login</h2>
          <p>Click below to sign in with Google</p>
          <div id="login-root"></div>
          <script type="module">
            // We'll use a simplified version of the app's login logic here
            // or just redirect to the main app with a flag
            window.location.href = "/?apk_auth=true";
          </script>
        </body>
      </html>
    `);
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
