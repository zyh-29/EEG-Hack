import Link from "next/link";
import { Camera, History, SearchX, Tag } from "lucide-react";
import { titleCase } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/state";
import type { SearchResponse } from "@/types";

/** Nothing to show, and what to do about it. */
export function NotFound({ result }: { result: SearchResponse }) {
  const known = result.object_name; // seen, only not at the time asked about
  const subject = result.keywords.join(" ");
  return (
    <Card className="animate-fade-in">
      <EmptyState
        icon={<SearchX />}
        title={known ? "Not seen then" : "Not seen yet"}
        description={result.answer}
        action={
          <div className="flex flex-col gap-2.5 sm:flex-row">
            {known ? (
              <Link href={`/search?q=${encodeURIComponent(known)}`}>
                <Button variant="primary" tabIndex={-1} className="w-full" icon={<History className="size-4" />}>
                  Show where it was last seen
                </Button>
              </Link>
            ) : (
              <>
                <Link href="/station">
                  <Button variant="primary" tabIndex={-1} className="w-full" icon={<Camera className="size-4" />}>
                    Start a camera
                  </Button>
                </Link>
                {subject && (
                  <Link href={`/items?add=${encodeURIComponent(subject)}`}>
                    <Button tabIndex={-1} className="w-full" icon={<Tag className="size-4" />}>
                      Teach Recall {titleCase(subject)}
                    </Button>
                  </Link>
                )}
              </>
            )}
          </div>
        }
      />
    </Card>
  );
}
