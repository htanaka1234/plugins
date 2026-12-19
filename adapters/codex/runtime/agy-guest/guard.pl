use strict;
use warnings;
# Landlock v6+ on Linux amd64. Isolate abstract UNIX sockets and signals as
# well as filesystem access. The auth seed is readable, never writable.
my $lane = shift;
die unless $lane =~ /\A[a-f0-9]{32}\z/;
my $root="/home/tester/jobs/$lane";
delete $ENV{DBUS_SESSION_BUS_ADDRESS};
$ENV{HOME}=$root;
$ENV{TMPDIR}="$root/tmp";
$ENV{XDG_RUNTIME_DIR}="$root/tmp";
$ENV{XDG_CONFIG_HOME}="$root/.config";
$ENV{XDG_DATA_HOME}="$root/.local/share";
umask 0077;
chdir "$root/work" or die $!;
die "ABI" unless syscall(444,0,0,1)>=6;
my $fs=(1<<16)-1;
my $attr=pack("Q<Q<Q<",$fs,0,3);
my $fd=syscall(444,$attr,length($attr),0);
die "create $!" if $fd<0;
sub allow {
 my ($path,$rights)=@_;
 sysopen(my $f,$path,0x200000) or die "open $path $!";
 my $rule=pack("Q<l<",$rights,fileno($f));
 syscall(445,$fd,1,$rule,0)==0 or die "rule $path $!";
}
allow("/usr",13);
allow("/etc",12);
allow("/proc/self",12);
allow("/proc/sys/kernel/osrelease",4);
allow("/dev/null",6);
allow("/dev/urandom",4);
allow("/dev/random",4);
allow($root,$fs & ~1);
allow("/home/tester/seed/auth",4);

syscall(446,$fd,0)==0 or die "restrict $!";
exec "/usr/local/bin/agy", "--no-server", @ARGV or die "exec $!";
