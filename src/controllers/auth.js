const axios = require('axios');
const bcrypt = require('bcrypt');

const toUser = (row) => ({
    id: row.user_id,
    hash: row.hash,
    name: row.full_name,
    email: row.email,
    role: row.user_role,
    avatar: (row.full_name || row.email || 'U').slice(0, 2).toUpperCase(),
});

const signUserToken = (req, user) => {
    const signed = req.f.jwt.sign(
        { hash: user.hash, hash_login: user.hash_login },
        req.setting.jwt_private,
        req.setting.session_duration,
    );
    return signed.token;
};

const hasLegacyPasswordColumn = async (req) => {
    const [columns] = await req.db.query("SHOW COLUMNS FROM users LIKE 'password'");
    return columns.length > 0;
};

const selectUserForPassword = async (req, whereSql, values) => {
    const includeLegacyPassword = await hasLegacyPasswordColumn(req);
    const passwordColumn = includeLegacyPassword ? ', password' : '';
    const [rows] = await req.db.query(
        `SELECT user_id, hash, full_name, email, user_role, hash_login, password_hash${passwordColumn}
         FROM users ${whereSql} LIMIT 1`,
        values
    );
    return { rows, includeLegacyPassword };
};

const checkPassword = async (user, password, includeLegacyPassword = false) => {
    if (user.password_hash) return bcrypt.compare(password, user.password_hash);
    if (includeLegacyPassword && user.password) return String(user.password) === String(password);
    return false;
};

exports.login = async (req, res) => {
    const { email, password } = req.body;
    if (!email || !password) return res.json(req.f.json.fail(400, 'Email and password are required.'));

    try {
        const { rows, includeLegacyPassword } = await selectUserForPassword(req, 'WHERE email = ?', [email]);

        if (rows.length === 0) return res.json(req.f.json.fail(404, 'User not found. Please register first.'));
        const user = rows[0];

        const ok = await checkPassword(user, password, includeLegacyPassword);
        if (!ok) return res.json(req.f.json.fail(401, user.password_hash ? 'Invalid email or password.' : 'This account needs a password reset.'));

        if (!user.password_hash && includeLegacyPassword) {
            const password_hash = await bcrypt.hash(password, 10);
            await req.db.query('UPDATE users SET password_hash = ?, updated_at = NOW() WHERE user_id = ?', [password_hash, user.user_id]);
        }

        return res.json(req.f.json.success({ token: signUserToken(req, user), user: toUser(user) }));
    } catch (error) {
        console.error('Login error:', error);
        return res.json(req.f.json.error('Login failed.'));
    }
};

exports.register = async (req, res) => {
    const { name, full_name, email, password } = req.body;
    const userName = full_name || name;
    if (!userName || !email || !password) return res.json(req.f.json.fail(400, 'Name, email, and password are required.'));
    if (String(password).length < 6) return res.json(req.f.json.fail(400, 'Password must be at least 6 characters.'));

    try {
        const [existing] = await req.db.query('SELECT user_id FROM users WHERE email = ? LIMIT 1', [email]);
        if (existing.length > 0) return res.json(req.f.json.fail(409, 'Email already exists.'));

        const hash = req.f.generate();
        const hash_login = req.f.generate('', 32);
        const password_hash = await bcrypt.hash(password, 10);
        const [result] = await req.db.query(
            `INSERT INTO users (hash, single_id, full_name, email, user_role, hash_login, password_hash)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [hash, 1, userName, email, 'admin', hash_login, password_hash]
        );

        const user = { user_id: result.insertId, hash, full_name: userName, email, user_role: 'admin', hash_login };
        return res.json(req.f.json.success({ token: signUserToken(req, user), user: toUser(user) }));
    } catch (error) {
        console.error('Register error:', error);
        return res.json(req.f.json.error('Registration failed.'));
    }
};

exports.me = async (req, res) => {
    return res.json(req.f.json.success({
        id: req.user_id,
        hash: req.hash,
        name: req.full_name,
        email: req.email,
        role: req.user_role,
        avatar: (req.full_name || 'U').slice(0, 2).toUpperCase(),
    }));
};

exports.changePassword = async (req, res) => {
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
        return res.json(req.f.json.fail(400, 'Current password and new password are required.'));
    }

    if (String(newPassword).length < 6) {
        return res.json(req.f.json.fail(400, 'New password must be at least 6 characters.'));
    }

    try {
        const { rows, includeLegacyPassword } = await selectUserForPassword(req, 'WHERE user_id = ?', [req.user_id]);
        if (rows.length === 0) return res.json(req.f.json.fail(404, 'User not found.'));

        const user = rows[0];
        const ok = await checkPassword(user, currentPassword, includeLegacyPassword);
        if (!ok) return res.json(req.f.json.fail(401, 'Current password is incorrect.'));

        const password_hash = await bcrypt.hash(newPassword, 10);
        const hash_login = req.f.generate('', 32);
        await req.db.query(
            'UPDATE users SET password_hash = ?, hash_login = ?, updated_at = NOW() WHERE user_id = ?',
            [password_hash, hash_login, req.user_id]
        );

        const updatedUser = { ...user, hash_login, password_hash };
        return res.json(req.f.json.success({ token: signUserToken(req, updatedUser), user: toUser(updatedUser) }));
    } catch (error) {
        console.error('Change password error:', error);
        return res.json(req.f.json.error('Password change failed.'));
    }
};

exports.get_login = async (req, res) => {
    try {
        if (Number(process.env.DEV) == 1) {
            console.log(req.f.jwt.sign({ hash: '23j4g3g452g54', hash_login: '123' }, req.setting.jwt_private, req.setting.session_duration))
        }

        const response = await axios.post(
            `${req.setting.single_id_endpoint}/get_login`,
            { api_key: req.setting.single_id_api_key },
            { timeout: 5000 },
        );
        if (response.data.status != 'success') return res.json(req.f.json.fail(400, 'single_id connection failed'));
        return res.json(req.f.json.success({ login_token: response.data.data.login_token, redirect_url: response.data.data.login_url }));
    } catch (error) {
        return res.json(req.f.json.fail(400, 'Cannot connect to single_id'));
    }
}
