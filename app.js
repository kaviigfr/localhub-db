const express = require('express');
const session = require('express-session');
const app = express();

app.set('view engine', 'ejs');
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static('public'));

app.use(session({
    secret: 'localhub_secret',
    resave: false,
    saveUninitialized: false
}));

// Routes
app.get('/', (req, res) => {
    res.redirect('/login');
});

// Login routes
app.get('/login', (req, res) => {
    res.render('login', { error: null });
});

const pool = require('./db');
const bcrypt = require('bcrypt');

// Register routes
app.get('/register', (req, res) => {
    res.render('register', { error: null });
});

app.post('/register', async (req, res) => {
    const { name, email, password, role } = req.body;
    try {
        const hashedPassword = await bcrypt.hash(password, 10);
        await pool.query(
            'INSERT INTO users (name, email, password, role, created_at, updated_at) VALUES ($1, $2, $3, $4, NOW(), NOW())',
            [name, email, hashedPassword, role]
        );
        res.redirect('/login');
    } catch (err) {
        res.render('register', { error: 'Email already exists or something went wrong.' });
    }
});

app.post('/login', async (req, res) => {
    const { email, password } = req.body;
    try {
        const result = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
        const user = result.rows[0];

        console.log('User found:', user);
        console.log('Password entered:', password);

        if (!user) {
            return res.render('login', { error: 'User not found.' });
        }

        const match = await bcrypt.compare(password, user.password);
        console.log('Password match:', match);
        
        if (!match) {
            return res.render('login', { error: 'Incorrect password.' });
        }

        req.session.user = {
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role
        };

        res.redirect('/dashboard');

    } catch (err) {
        console.log('Error:', err);
        res.render('login', { error: 'Something went wrong.' });
    }
});

// Middleware to protect routes
function requireLogin(req, res, next) {
    if (!req.session.user) return res.redirect('/login');
    next();
}

// Dashboard route
app.get('/dashboard', requireLogin, (req, res) => {
    res.render('dashboard', { user: req.session.user });
});

app.get('/logout', (req, res) => {
    req.session.destroy();
    res.redirect('/login');
});

// Listings routes
app.get('/listings/create', requireLogin, (req, res) => {
    res.render('create-listing', { user: req.session.user, error: null, success: null });
});

app.post('/listings/create', requireLogin, async (req, res) => {
    const { title, description, price, category, location } = req.body;
    try {
        await pool.query(
            'CALL place_listing_with_notification($1, $2, $3, $4, $5, $6, $7)',
            [req.session.user.id, title, description, price, category, location, 'default.jpg']
        );
        res.render('create-listing', { user: req.session.user, error: null, success: 'Listing posted successfully!' });
    } catch (err) {
        res.render('create-listing', { user: req.session.user, error: err.message, success: null });
    }
});

// Messages routes
app.get('/messages', requireLogin, async (req, res) => {
    try {
        const messages = await pool.query(
            'SELECT m.*, u.name as sender_name FROM messages m JOIN users u ON m.sender_id = u.id WHERE m.receiver_id = $1 ORDER BY m.created_at DESC',
            [req.session.user.id]
        );
        const unread = await pool.query(
            'SELECT get_unread_message_count($1) as count',
            [req.session.user.id]
        );
        res.render('messages', { 
            user: req.session.user, 
            messages: messages.rows,
            unreadCount: unread.rows[0].count,
            error: null, 
            success: null 
        });
    } catch (err) {
        res.render('messages', { user: req.session.user, messages: [], unreadCount: 0, error: err.message, success: null });
    }
});

app.post('/messages/send', requireLogin, async (req, res) => {
    const { receiver_id, body } = req.body;
    try {
        await pool.query('CALL send_message_to_user($1, $2, $3)',
            [req.session.user.id, receiver_id, body]
        );
        res.redirect('/messages');
    } catch (err) {
        res.redirect('/messages');
    }
});

app.get('/listings', requireLogin, async (req, res) => {
    try {
        const result = await pool.query(
            'SELECT l.*, u.name as seller_name FROM listings l JOIN users u ON l.user_id = u.id WHERE l.status = $1 ORDER BY l.created_at DESC LIMIT 50',
            ['active']
        );
        res.render('listings', { user: req.session.user, listings: result.rows });
    } catch (err) {
        res.render('listings', { user: req.session.user, listings: [] });
    }
});

app.get('/profile', requireLogin, async (req, res) => {
    try {
        const avgRating = await pool.query(
            'SELECT get_average_rating($1, $2) as rating',
            [req.session.user.id, 'listing']
        );
        const listingCount = await pool.query(
            'SELECT get_user_listing_count($1, $2) as count',
            [req.session.user.id, 'listings']
        );
        const gigCount = await pool.query(
            'SELECT get_user_listing_count($1, $2) as count',
            [req.session.user.id, 'gigs']
        );
        res.render('profile', {
            user: req.session.user,
            rating: avgRating.rows[0].rating,
            listingCount: listingCount.rows[0].count,
            gigCount: gigCount.rows[0].count
        });
    } catch (err) {
        console.log(err);
    }
});

//admin user deactivation 
// Admin middleware
function requireAdmin(req, res, next) {
    if (!req.session.user || req.session.user.role !== 'admin') {
        return res.status(403).send('Access denied. Admins only.');
    }
    next();
}

// Admin routes
app.get('/admin', requireAdmin, async (req, res) => {
    try {
        const users = await pool.query(
            'SELECT * FROM users ORDER BY created_at DESC'
        );
        res.render('admin', { 
            user: req.session.user, 
            users: users.rows,
            success: null,
            error: null
        });
    } catch (err) {
        console.log(err);
    }
});

app.post('/admin/deactivate', requireAdmin, async (req, res) => {
    const { user_id } = req.body;
    try {
        await pool.query('CALL deactivate_user_content($1, $2)',
            [req.session.user.id, user_id]
        );
        const users = await pool.query('SELECT * FROM users ORDER BY created_at DESC');
        res.render('admin', {
            user: req.session.user,
            users: users.rows,
            success: `User ${user_id} content deactivated successfully!`,
            error: null
        });
    } catch (err) {
        const users = await pool.query('SELECT * FROM users ORDER BY created_at DESC');
        res.render('admin', {
            user: req.session.user,
            users: users.rows,
            success: null,
            error: err.message
        });
    }
});

app.get('/reviews', requireLogin, async (req, res) => {
    try {
        const reviews = await pool.query(
            `SELECT r.*, u.name as reviewer_name FROM reviews r 
             JOIN users u ON r.reviewer_id = u.id 
             WHERE r.reviewed_id = $1 
             ORDER BY r.created_at DESC`,
            [req.session.user.id]
        );
        res.render('reviews', {
            user: req.session.user,
            reviews: reviews.rows,
            success: null,
            error: null
        });
    } catch (err) {
        console.log(err);
    }
});

app.post('/reviews/add', requireLogin, async (req, res) => {
    const { reviewed_id, rating, comment, type } = req.body;
    try {
        await pool.query(
            'INSERT INTO reviews (reviewer_id, reviewed_id, rating, comment, type, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, NOW(), NOW())',
            [req.session.user.id, reviewed_id, rating, comment, type]
        );
        const reviews = await pool.query(
            `SELECT r.*, u.name as reviewer_name FROM reviews r 
             JOIN users u ON r.reviewer_id = u.id 
             WHERE r.reviewed_id = $1 ORDER BY r.created_at DESC`,
            [req.session.user.id]
        );
        res.render('reviews', { user: req.session.user, reviews: reviews.rows, success: 'Review submitted!', error: null });
    } catch (err) {
        const reviews = await pool.query(
            `SELECT r.*, u.name as reviewer_name FROM reviews r 
             JOIN users u ON r.reviewer_id = u.id 
             WHERE r.reviewed_id = $1 ORDER BY r.created_at DESC`,
            [req.session.user.id]
        );
        res.render('reviews', { user: req.session.user, reviews: reviews.rows, success: null, error: err.message });
    }
});

app.listen(3000, () => {
    console.log('LocalHub running on http://localhost:3000');
});



