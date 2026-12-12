# Demo checklist

## The day before
- [ ] **My items:** 3 to 5 photos of each item you will show, at different angles, on the surface you will use.
- [ ] **Shelf:** fix the camera in place first, then on Inventory take one photo of the shelf full and one empty. A shelf belongs to the phone and browser it was set up with; with another phone, delete it and add it again.
- [ ] **Keys:** they are the hardest item. They should fill at least a tenth of the picture's width, so stand the camera about 50 cm away. If they are still missed, use a laptop, mug or AirPods.
- [ ] **Backup video:** record one good run with Cmd + Shift + 5, or `screencapture -v ~/Desktop/recall-demo.mov` (Ctrl + C stops it).

## At the venue
1. Turn on a phone's hotspot and connect the Mac to it. Venue Wi-Fi often stops devices from reaching each other.
2. Only then run `scripts/demo.sh`: the address is fixed when it starts. If the network changes, stop it and run it again.
3. On the Mac open `https://localhost:3000/cameras`. Scan the code with the camera phone, accept the warning, name it, tap **Start watching**.
4. Plug in the Mac and the phone. Turn off notifications on both.

## The story (2 minutes)
1. Put the item down in view. Wait until its name appears on the camera phone.
2. Move it somewhere else in view. Wait for "moved".
3. On the Mac: search "Where are my keys?".
4. **Show me where**: the 3D space flies to it. Open 3D space once beforehand, so the models are loaded.
5. **See its journey**: both places, in order.
6. Take products off the shelf: the panel in 3D turns amber, then red.

If something goes wrong, play the backup video.
