-- Remaining feed indexes, split because Sites accepts at most 20 statements
-- per migration. Apply after 2026-11-30-community-feed.sql.
CREATE INDEX idx_community_reactions_target ON app.reactions (target_type, target_id, kind);
CREATE INDEX idx_community_posts_merchant ON app.community_posts (merchant_id, status);
CREATE INDEX idx_community_user_penalties ON app.user_penalties (user_id, created_at);
