-- Editorial category shown on Community cards. Older publishing clients can omit it.
ALTER TABLE public.nodal_news ADD COLUMN category text NOT NULL DEFAULT 'news'
 CHECK(category IN ('news','policy','case','funding','network'));
