import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Search } from '@/components/icons';
import { Button } from '@/components/ui/button';

export default function NotFound() {
  const { pathname } = useLocation();

  useEffect(() => {
    console.error('404: no page at', pathname);
  }, [pathname]);

  return (
    <div className="mx-auto w-full max-w-[1360px] pb-12">
      <section className="rounded-xl border border-border/70 bg-card px-6 py-12 text-center shadow-card">
        <span aria-hidden className="mx-auto grid h-10 w-10 place-items-center rounded-xl bg-muted text-muted-foreground">
          <Search weight="duotone" className="h-5 w-5" />
        </span>
        <h1 className="mt-3 text-[18px] font-semibold">We could not find that page</h1>
        <p className="mt-1 text-[13px] text-muted-foreground">The link may be old, or the address mistyped.</p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <Button asChild size="sm"><Link to="/">Go to the dashboard</Link></Button>
          <Button asChild size="sm" variant="outline"><Link to="/shipments">See shipments</Link></Button>
        </div>
      </section>
    </div>
  );
}
