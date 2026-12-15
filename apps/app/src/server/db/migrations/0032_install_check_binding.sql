-- The mobile install check for apps that pass their own user id to the store: the user id the
-- owner's test device bound to the test code, so a Sandbox purchase for it proves the path.
ALTER TABLE "settings" ADD COLUMN "install_check_binding" jsonb;
