-- Add the optional double-person room theme introduced by the ingredient
-- feature. Existing rooms keep working with a null theme.
ALTER TABLE app.rooms ADD COLUMN theme jsonb;
