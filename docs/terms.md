# Terms

Revised: 2026-12-22

This page applies to the unofficial Safera app for Homey. Safera Cloud shows it as the partner's terms of service when you connect a stove guard to Homey. It is a plain description of what the app is and is not. It is not legal advice.

## Who provides the app

The app is made by Thomas Torp, a private individual, as a hobby project. It is not made, endorsed or supported by Safera Oy or by Athom B.V. Contact goes through the project's GitHub repository: <https://github.com/thotorp/homey-safera>.

The app is free, open source software under the MIT licence. It is provided as is and without warranty, as the [licence](../LICENSE) says.

## What it is

A convenience for notifications and automation in Homey. It shows alarms, cooking and daily measurements that Safera Cloud sends.

The app only reads. It cannot switch the stove, silence or acknowledge an alarm, or change any setting on the stove guard.

## What it is not

It is not a fire alarm, not a safety device and not a replacement for the stove guard or for a smoke detector.

Messages depend on the stove guard's Wi-Fi, the internet, Safera Cloud, Athom's webhook service and your Homey. They can be delayed or lost. Measurements arrive once a day. Never rely on the app for the safety of people or property.

Messages are identified only by the serial number of the stove guard, and Safera does not sign them. Someone who knows the serial number could send false messages to your Homey or, with some effort, receive the notifications from your stove guard. A notification from the app is therefore not proof of what happened in the kitchen. Keep the serial number private. See [SECURITY.md](../SECURITY.md).

## What you share

When you sign in on Safera's page and press Agree and Connect, you ask Safera to send your account details and the data from the stove guards you tick to your own Homey, through Athom's webhook service. What is sent, what the app keeps and how to stop it is described in [privacy.md](privacy.md).

Only share stove guards that are yours. Only use the sign-in window that your own Homey opens. One Homey follows at most four stove guards.

Your use of Safera Cloud and of Homey is covered by Safera's and Athom's own terms.

## Availability

The app works through one connection in Safera Cloud that the developer has created for all users. If Safera changes or closes that service, if the developer switches the connection off, or if the project ends, the app stops receiving data for everyone. There is no promise of continued operation or support.

The app is a first test version and has not yet been verified against a real stove guard.
