-- The Inbox entry for someone the host removes (D-014, #201). It's about an event, so notification_event already covers
-- it. Its rows are always inbox only: push_status is NONE, whatever the user's push setting.
ALTER TABLE notification
	DROP CONSTRAINT notification_type,
	ADD CONSTRAINT notification_type CHECK (type IN ('SPOT_OFFERED', 'SPOT_CONFIRMED', 'EVENT_CHANGED',
		'EVENT_CANCELLED', 'EVENT_REMINDER', 'FRIEND_ACCEPTED', 'REPORT_RECEIVED', 'REPORT_REVIEWED', 'EVENT_HIDDEN',
		'RSVP_REMOVED'));
