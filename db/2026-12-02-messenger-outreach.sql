-- 2026-12-02: outreach moves from e-mail to messengers (Belarus advertising law, art. 12).
UPDATE leads SET channel = 'instagram', handle = 'https://instagram.com/usaautoserviceby', notes = TRIM(COALESCE(notes, '') || ' | email: usa-autoservice@yandex.by (instagram)'), updated_at = datetime('now') WHERE id = 30;
UPDATE leads SET channel = 'viber', handle = '+375293726365', notes = TRIM(COALESCE(notes, '') || ' | email: riamotors@mail.ru (viber-link)'), updated_at = datetime('now') WHERE id = 33;
UPDATE leads SET channel = 'instagram', handle = 'https://instagram.com/redcarsto', notes = TRIM(COALESCE(notes, '') || ' | email: redcarsto@mail.ru (instagram)'), updated_at = datetime('now') WHERE id = 29;
UPDATE leads SET channel = 'instagram', handle = 'https://instagram.com/1km_by', notes = TRIM(COALESCE(notes, '') || ' | email: info@1km.by (instagram)'), updated_at = datetime('now') WHERE id = 27;
UPDATE leads SET channel = 'viber', handle = '+375296946060', notes = TRIM(COALESCE(notes, '') || ' | email: stoperec@mail.ru (viber-link)'), updated_at = datetime('now') WHERE id = 24;
UPDATE leads SET channel = 'viber', handle = '+375297753956', notes = TRIM(COALESCE(notes, '') || ' | email: rkpp.by@yandex.ru (viber-link)'), updated_at = datetime('now') WHERE id = 20;
UPDATE leads SET channel = 'vk', handle = 'https://vk.com/ustanovkagbo_v_minske', notes = TRIM(COALESCE(notes, '') || ' | email: info@ustanovkagbo.by (vk)'), updated_at = datetime('now') WHERE id = 18;
UPDATE leads SET channel = 'viber', handle = '+375295233922', notes = TRIM(COALESCE(notes, '') || ' | email: autonewart@gmail.com (viber-link)'), updated_at = datetime('now') WHERE id = 15;
UPDATE leads SET channel = 'vk', handle = 'https://vk.com/rtrg', notes = TRIM(COALESCE(notes, '') || ' | email: turbomikron@gmail.com (vk)'), updated_at = datetime('now') WHERE id = 9;
UPDATE leads SET channel = 'viber', handle = '+375296410400', notes = TRIM(COALESCE(notes, '') || ' | email: megatronavtominsk@gmail.com (phone)'), updated_at = datetime('now') WHERE id = 28;
UPDATE leads SET channel = 'viber', handle = '+375293295282', notes = TRIM(COALESCE(notes, '') || ' | email: nata-25132@tut.by (phone)'), updated_at = datetime('now') WHERE id = 17;
UPDATE leads SET channel = 'viber', handle = '+375293352065', notes = TRIM(COALESCE(notes, '') || ' | email: starkronos@tut.by (phone)'), updated_at = datetime('now') WHERE id = 14;
UPDATE leads SET channel = 'viber', handle = '+375333942757', notes = TRIM(COALESCE(notes, '') || ' | email: Favoritauto80@gmail.com (phone)'), updated_at = datetime('now') WHERE id = 10;
-- Everything else keeps channel='email' and gets no outreach until there is a real consent path.
