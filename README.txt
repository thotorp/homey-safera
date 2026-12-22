Follow your Safera Sense stove guard with Wi-Fi in Homey. See when the stove alarm goes off and when it is cleared, when cooking starts and ends, and get the daily temperature, humidity and air quality readings from Safera Cloud.

The app only listens. It can never switch the stove, silence an alarm or change a setting on the stove guard.

Alarms and cooking normally arrive within seconds. Measurements arrive once a day, shortly after midnight, because that is how Safera delivers them. Homey cannot fetch newer values on request.

Homey is an extra notification channel, not a fire alarm. Messages depend on the internet, Safera Cloud and Homey, and can be delayed or lost.

Setup is short. You need a Safera Cloud account with the stove guard already added. Add the device in Homey and press Sign in to Safera. Safera's own page opens, where you sign in with email, Google or Facebook, press Agree, tick your stove guard and press Connect. Homey never sees your password.

When you agree, Safera sends your account details and device list through Homey's webhook service to your own Homey. The app uses only the device ids and names. The developer of the app receives nothing.

Messages are matched to your Homey by the serial number of the stove guard, and Safera does not sign them. Someone who knows your serial number could therefore send false messages to your Homey. Do not let safety depend on this app.

This is an unofficial community app and is not affiliated with Safera Oy. It is a first test version and has not yet been verified against a real stove guard.
