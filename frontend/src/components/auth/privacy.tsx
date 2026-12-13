import { ListGroup } from "@/components/ui/list";
import type { ReactNode } from "react";

function Item({ title, children }: { title: string; children: ReactNode }) {
  return (
    <li>
      <div className="relative space-y-1 px-4 py-3.5 text-sm">
        <h3 className="font-semibold">{title}</h3>
        <p className="text-muted">{children}</p>
      </div>
    </li>
  );
}

/** Keep in step with what the app stores; the App Store listing links here too. */
export function Privacy() {
  return (
    <div className="space-y-8">
      <ListGroup title="What Recall keeps">
        <Item title="Your account">
          Your name, email address and a scrambled form of your password, or the identifier Apple gives us. Also whether your account is for a house or a business, the business’s kind and name, and your phone number if you choose to give it. Our sign-in provider,
          Supabase, stores them along with the time, IP address and browser of each sign-in.
        </Item>
        <Item title="Pictures from your cameras">
          Recall saves a picture when something in view changes, with the items it found, where and when. People who are
          in view can appear in them. Recall doesn’t recognize faces or identify anyone.
        </Item>
        <Item title="What you add">
          Photos and names of your items, shelves and their stock levels, camera positions, alerts, and the questions you ask.
        </Item>
        <Item title="Your plan">
          If you buy a membership, Whop handles the payment. Recall gets the plan and its renewal date, never your card.
        </Item>
      </ListGroup>
      <ListGroup title="Where it stays">
        <Item title="On your Recall computer">
          Pictures are analyzed on the computer that runs Recall and kept there. If it was set up with cloud storage, they are
          kept in a private Supabase database instead.
        </Item>
        <Item title="Never sold, never used for ads">
          Recall has no advertising, no analytics and no tracking across other apps or websites.
        </Item>
      </ListGroup>
      <ListGroup title="Your choices">
        <Item title="Delete a picture">Open it in Memories and delete it.</Item>
        <Item title="Delete everything">
          Account → Delete Account removes your account, pictures, items and history for good, right away.
        </Item>
      </ListGroup>
    </div>
  );
}
