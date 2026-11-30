"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";

export function DisconnectToolDialog({ name, disabled, onDisconnect, className }: {
  name: string; disabled: boolean; onDisconnect: () => Promise<void>; className?: string;
}) {
  const [open, setOpen] = useState(false);
  return <AlertDialog open={open} onOpenChange={setOpen}>
    <AlertDialogTrigger render={<Button type="button" variant="outline" className={className} disabled={disabled} />}>Disconnect {name}</AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Disconnect {name}?</AlertDialogTitle>
        <AlertDialogDescription>This account connection is shared across your agents. Disconnecting removes their access to this account. {name} will stay enabled for this agent, so you can reconnect later.</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel className="min-h-11">Cancel</AlertDialogCancel>
        <Button type="button" variant="destructive" className="min-h-11" disabled={disabled} onClick={() => { setOpen(false); void onDisconnect(); }}>Disconnect account</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
